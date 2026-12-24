package app.waftmail.android

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Run only on an isolated emulator that already contains the demo mailbox. */
@RunWith(AndroidJUnit4::class)
class WaftApplicationTest {
    private lateinit var app: WaftApplication
    private val empty = byteArrayOf()
    private val body = "You have new mail."
    private val thread = "demo-waftmail:th:th-roadmap"

    @Before
    fun requireFixture() {
        val args = InstrumentationRegistry.getArguments()
        check(args.getString("waftFixture")?.matches(Regex("WaftMail_Test_[a-zA-Z0-9_-]+")) == true)
        check(BuildConfig.DEBUG && (Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish"))
        app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as WaftApplication
        val path = File(app.dataDir, "waftmail.sqlite").absolutePath
        SQLiteDatabase.openDatabase(path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
            db.rawQuery("SELECT id,provider FROM accounts", null).use { rows ->
                check(rows.count == 1 && rows.moveToFirst() &&
                    rows.getString(0) == "demo-waftmail" && rows.getString(1) == "demo")
            }
        }
    }

    @Test
    fun scheduledMail() {
        val scheduler = app.getSystemService(android.app.job.JobScheduler::class.java)
        fun read() = org.json.JSONObject(checkNotNull(app.syncSettings("read", empty)).decodeToString())
        fun save(settings: org.json.JSONObject) {
            app.syncSettings("save", settings.toString().toByteArray())
        }
        val original = read()
        try {
            val settings = read().put("enabled", true).put("minutes", 30).put("wifi", false)
                .put("live", true).put("excluded", org.json.JSONArray().put("skip"))
            save(settings)
            val job = checkNotNull(scheduler.getPendingJob(41501))
            assertTrue(job.isPeriodic && job.isPersisted)
            assertEquals(1800000L, job.intervalMillis)
            assertNull(app.syncAllowed("live", "skip".toByteArray()))
            assertNotNull(app.syncAllowed("live", "include".toByteArray()))
            save(settings.put("enabled", false))
            assertNull(scheduler.getPendingJob(41501))
            assertNull(app.syncAllowed("live", "include".toByteArray()))
            assertTrue(runCatching { save(settings.put("minutes", 1)) }.isFailure)
            assertEquals(30, read().getInt("minutes"))
            System.loadLibrary("waftmail_lib")
            assertEquals(0, app.receiveScheduled(app.dataDir.absolutePath))
        } finally {
            save(original)
        }
    }

    @Test
    fun credentialRoundTrip() {
        val id = "fixture-" + UUID.randomUUID()
        val message = "synthetic-emulator-only"
        val bytes = message.toByteArray()
        try {
            assertNull(app.loadCredential(id, empty))
            app.saveCredential(id, bytes)
            assertTrue(bytes.all { it == 0.toByte() })
            val vault = app.getSharedPreferences("waft_secrets", Context.MODE_PRIVATE)
            val ciphertext = checkNotNull(vault.getString(id, null))
            assertFalse(ciphertext.contains(message))
            assertArrayEquals(message.toByteArray(), app.loadCredential(id, empty))
            app.saveCredential(id, "updated".toByteArray())
            assertNotEquals(ciphertext, vault.getString(id, null))
            assertArrayEquals("updated".toByteArray(), app.loadCredential(id, empty))
        } finally {
            app.removeCredential(id, empty)
        }
        assertNull(app.loadCredential(id, empty))
    }

    @Test
    fun privateFilesStayPrivate() {
        val file = File.createTempFile("waft-test", ".txt", app.filesDir)
        try {
            file.writeText("synthetic")
            val path = file.absolutePath.toByteArray()
            assertTrue(runCatching { app.saveExport(file.name, path) }.exceptionOrNull() is IllegalArgumentException)
            assertTrue(runCatching { app.openAttachment(file.name, path) }.exceptionOrNull() is IllegalArgumentException)
        } finally {
            file.delete()
        }
    }

    private fun tap(handle: String) = Intent("app.waftmail.android.NEW_MAIL").putExtra("waft.handle", handle)

    @Test
    fun notifications() {
        val alerts = app.getSharedPreferences("waft_alerts", Context.MODE_PRIVATE)
        val state = app.getSharedPreferences("waft_notification", Context.MODE_PRIVATE)
        val manager = app.getSystemService(NotificationManager::class.java)
        check(manager.areNotificationsEnabled()) { "Allow notifications on the test emulator first" }
        check(manager.activeNotifications.none { it.id == 42 })
        val wasEnabled = alerts.getBoolean("enabled", false)
        val previousBody = alerts.getString("body", null) ?: body
        val previousEvents = alerts.getString("events", null)
        fun active() = manager.activeNotifications.firstOrNull { it.id == 42 }?.notification
        fun awaitVisible(visible: Boolean) {
            repeat(60) {
                if ((active() != null) == visible) return
                SystemClock.sleep(50)
            }
            fail("Expected notification visible=$visible")
        }
        fun handle() = state.all.keys.single { it != "last" }
        try {
            app.configureNotifications("0", body.toByteArray())
            app.showNewMail(thread, body.toByteArray())
            assertTrue(state.all.isEmpty())
            app.configureNotifications("1", body.toByteArray())
            app.showNewMail(thread, body.toByteArray())
            awaitVisible(true)
            val item = checkNotNull(active())
            assertEquals(Notification.VISIBILITY_PRIVATE, item.visibility)
            assertEquals(Notification.CATEGORY_EMAIL, item.category)
            assertEquals(body, item.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
            assertNotNull(item.contentIntent)
            val first = handle()
            app.receiveTap(tap("last"))
            app.receiveTap(tap(UUID.randomUUID().toString()))
            assertNull(app.takeNotification("", empty))
            app.receiveRemote(UUID.randomUUID().toString())
            assertEquals(first, handle())
            app.receiveTap(tap(first))
            assertArrayEquals(thread.toByteArray(), app.takeNotification("", empty))
            app.receiveTap(tap(first))
            assertNull(app.takeNotification("", empty))
            manager.cancel(42)
            awaitVisible(false)
            app.receiveRemote("invalid")
            assertTrue(state.all.isEmpty())
            val event = UUID.randomUUID().toString()
            app.receiveRemote(event)
            awaitVisible(true)
            app.receiveTap(tap(handle()))
            assertArrayEquals(empty, app.takeNotification("", empty))
            app.receiveRemote(UUID.randomUUID().toString())
            app.receiveTap(tap(handle()))
            app.takeNotification("", empty)
            app.receiveRemote(event)
            assertTrue(state.all.isEmpty())
            app.showNewMail(thread, body.toByteArray())
            val last = handle()
            app.configureNotifications("0", body.toByteArray())
            awaitVisible(false)
            app.receiveTap(tap(last))
            assertNull(app.takeNotification("", empty))
        } finally {
            manager.cancel(42)
            state.edit().clear().commit()
            alerts.edit().putString("events", previousEvents).commit()
            app.configureNotifications(if (wasEnabled) "1" else "0", previousBody.toByteArray())
        }
        // Optional end-to-end case: the test driver taps this entry in the Android shade.
        if (InstrumentationRegistry.getArguments().getString("postForTap") == "true") {
            check(wasEnabled)
            app.showNewMail(thread, previousBody.toByteArray())
            awaitVisible(true)
        }
    }
}
