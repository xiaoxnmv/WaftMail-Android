package app.waftmail.android

import android.app.Application
import android.app.DownloadManager
import android.content.ContentValues
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Notification
import android.Manifest
import android.content.pm.PackageManager
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import android.os.Build
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File
import java.lang.ref.WeakReference
import android.content.Intent
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.annotation.Keep
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Private JNI methods. The webview cannot read or write entries directly. */
@Keep
class WaftApplication : Application() {
    @Volatile var foreground = WeakReference<MainActivity>(null)
    internal val instant by lazy { InstantSession(this) }
    internal val jobs by lazy { MailSchedule(this) }
    external fun receiveScheduled(directory: String): Int
    external fun listenForMail(directory: String): Boolean
    external fun mailNetworkChanged()

    // An IDLE event received before any Activity has started. Fetching mail still
    // belongs to the ordinary job and uses its account lock and notification rules.
    fun inboxSignal(account: String, unused: ByteArray): ByteArray? {
        if (jobs.allowed("listener", account)) {
            jobs.request()
            if (alertsEnabled) preferences.getString("body", null)?.let { notifyMail("", it) }
        }
        return null
    }

    fun syncAllowed(mode: String, account: ByteArray): ByteArray? =
        if (jobs.allowed(mode, account.decodeToString())) byteArrayOf(1) else null

    fun syncSettings(action: String, data: ByteArray): ByteArray {
        if (action == "startLive" || action == "test") check(preferences.getBoolean("enabled", false))
        if (action == "test") {
            notifyMail("", data.decodeToString(), test = true)
        }
        return jobs.settings(action, data).toString().toByteArray()
    }

    private val vault by lazy { getSharedPreferences("waft_secrets", MODE_PRIVATE) }
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    private fun key(create: Boolean): SecretKey {
        val alias = "waft.credentials.v1"
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        check(create && vault.all.isEmpty()) { "Credential key unavailable" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    }

    @Synchronized
    fun saveCredential(id: String, value: ByteArray): ByteArray? {
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key(true))
            cipher.updateAAD(id.toByteArray())
            check(cipher.iv.size == 12)
            val sealed = Base64.encodeToString(cipher.iv + cipher.doFinal(value), Base64.NO_WRAP)
            check(vault.edit().putString(id, sealed).commit())
            return null
        } finally {
            value.fill(0)
        }
    }

    @Synchronized
    fun loadCredential(id: String, unused: ByteArray): ByteArray? {
        val data = Base64.decode(vault.getString(id, null) ?: return null, Base64.NO_WRAP)
        require(data.size >= 28)
        return Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, data, 0, 12))
            updateAAD(id.toByteArray())
            doFinal(data, 12, data.size - 12)
        }
    }

    @Synchronized
    fun removeCredential(id: String, unused: ByteArray): ByteArray? {
        check(vault.edit().remove(id).commit())
        return null
    }

    fun notificationSettings(id: String, unused: ByteArray): ByteArray? {
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return null
    }

    private fun mime(name: String) =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
            ?: "application/octet-stream"

    private fun privateSource(raw: ByteArray, root: File): File {
        val file = File(raw.decodeToString()).canonicalFile
        require(file.isFile && file.toPath().startsWith(root.canonicalFile.toPath()))
        return file
    }

    fun openAttachment(name: String, source: ByteArray): ByteArray? {
        require(name == File(name).name && name != ".." && name != ".")
        // Tauri's Android app_data_dir resolves to Context.dataDir (not filesDir).
        val original = privateSource(source, File(dataDir, "attachments"))
        val directory = File(cacheDir, "waft-open").apply { mkdirs() }
        directory.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86400000 }
            ?.forEach { it.deleteRecursively() }
        val copy = File(File(directory, java.util.UUID.randomUUID().toString()), name)
        original.copyTo(copy)
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", copy)
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime(name))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        startActivity(Intent.createChooser(view, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return null
    }

    fun printMail(id: String, html: ByteArray): ByteArray? {
        checkNotNull(foreground.get()).mailPrinter.preview(html.decodeToString())
        return null
    }

    fun openDownloads(id: String, unused: ByteArray): ByteArray? {
        startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return null
    }

    fun saveExport(name: String, source: ByteArray): ByteArray? {
        val original = privateSource(source, File(cacheDir, "waft-export"))
        require(original.name == name)
        val resolver = contentResolver
        val destination = if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mime(name))
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
        } else {
            checkNotNull(foreground.get()).createDocument(name, mime(name)) ?: return null
        }
        try {
            checkNotNull(resolver.openOutputStream(destination, "w")).use { out ->
                original.inputStream().use { it.copyTo(out) }
            }
            if (Build.VERSION.SDK_INT >= 29) {
                val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                check(resolver.update(destination, done, null, null) == 1)
            }
            return destination.toString().toByteArray()
        } catch (error: Exception) {
            if (Build.VERSION.SDK_INT >= 29) runCatching { resolver.delete(destination, null, null) }
            throw error
        }
    }

    fun pushStatus(id: String, unused: ByteArray) = WaftPush.status(this)?.toByteArray()

    fun pairPush(origin: String, key: ByteArray): ByteArray? {
        WaftPush.pair(this, origin, key)
        return null
    }

    fun disconnectPush(id: String, unused: ByteArray): ByteArray? =
        if (WaftPush.disconnect(this)) byteArrayOf(1) else null

    private val preferences by lazy { getSharedPreferences("waft_alerts", MODE_PRIVATE) }
    internal val alertsEnabled get() = preferences.getBoolean("enabled", false)
    private val eventId = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")

    @Synchronized
    fun configureNotifications(enabled: String, text: ByteArray): ByteArray? {
        check(preferences.edit().putBoolean("enabled", enabled == "1")
            .putString("body", text.decodeToString()).commit())
        if (enabled != "1") {
            instant.stop()
            getSystemService(NotificationManager::class.java).cancel(42)
            notification.edit().clear().apply()
            notificationTarget.set(null)
        }
        return null
    }

    @Synchronized
    internal fun receiveRemote(id: String) {
        // Delivery retries may arrive after a newer event, even across process restarts.
        if (!eventId.matches(id)) return
        val events = preferences.getString("events", null)?.split(',').orEmpty()
        if (id in events) return
        preferences.edit().putString("events", (events.takeLast(31) + id).joinToString(",")).apply()
        if (foreground.get() == null) jobs.request()
        val visible = foreground.get()
        if (visible != null) {
            visible.refreshInbox()
        } else if (preferences.getBoolean("enabled", false)) {
            notifyMail("", preferences.getString("body", null) ?: return)
        }
    }

    private val notificationTarget = AtomicReference<String?>()
    private val notification by lazy { getSharedPreferences("waft_notification", MODE_PRIVATE) }

    fun isForeground(id: String, unused: ByteArray): ByteArray? =
        if (foreground.get() != null) byteArrayOf(1) else null

    fun showNewMail(thread: String, text: ByteArray): ByteArray? {
        if (foreground.get() == null) notifyMail(thread, text.decodeToString())
        return null
    }

    // External intents cannot choose a mailbox or trigger an arbitrary URL. The sole
    // active notification points to a random, single-use handle kept in app storage.
    @Synchronized
    private fun notifyMail(thread: String, body: String, test: Boolean = false) {
        // The activity or setting may have changed while Rust scheduled this worker.
        if ((!test && foreground.get() != null) || !preferences.getBoolean("enabled", false)) return
        val manager = getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled() || (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)) {
            check(!test)
            return
        }
        val now = System.currentTimeMillis()
        val recent = now - notification.getLong("last", 0) in 0L..30000L
        // A generic wake-up must never replace a local notification with a valid thread target.
        if (!test && thread.isEmpty() && recent) return
        val channel = "new-mail"
        manager.createNotificationChannel(NotificationChannel(channel, "Waft", NotificationManager.IMPORTANCE_DEFAULT))
        if (manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) {
            check(!test)
            return
        }
        if (test) {
            manager.notify(43, Notification.Builder(this, channel)
                .setSmallIcon(R.drawable.waft_mail).setContentTitle(getString(R.string.app_name))
                .setContentText("Waft · $body").setTimeoutAfter(5000).setOnlyAlertOnce(true).build())
            return
        }
        val id = UUID.randomUUID().toString()
        val intent = Intent(this, MainActivity::class.java).setAction("app.waftmail.android.NEW_MAIL")
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("waft.handle", id)
        val tap = PendingIntent.getActivity(this, 42, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val item = Notification.Builder(this, channel)
            .setSmallIcon(R.drawable.waft_mail)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(body)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setOnlyAlertOnce(recent)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(Notification.CATEGORY_EMAIL)
            .build()
        if (!notification.edit().clear().putLong("last", now).putString(id, thread).commit()) return
        manager.notify(42, item)
    }

    @Synchronized
    internal fun receiveTap(intent: Intent?) {
        if (intent?.action != "app.waftmail.android.NEW_MAIL") return
        val id = intent.getStringExtra("waft.handle") ?: return
        if (!eventId.matches(id)) return
        val target = notification.getString(id, null) ?: return
        if (!notification.edit().clear().commit()) return
        notificationTarget.set(target)
    }

    fun takeNotification(id: String, unused: ByteArray): ByteArray? =
        notificationTarget.getAndSet(null)?.toByteArray()
}
