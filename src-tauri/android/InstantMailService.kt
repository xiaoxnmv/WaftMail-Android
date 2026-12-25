package app.waftmail.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import org.json.JSONObject
import java.util.concurrent.Executors

// Persist consent, never "running". A stopped service must not appear connected.
internal class InstantSession(private val app: WaftApplication) {
    private val prefs = app.getSharedPreferences("mail_schedule", Context.MODE_PRIVATE)
    private val service get() = Intent(app, InstantMailService::class.java)
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private var starting = false
    private var failed = false
    @Volatile var active = false
        private set
    val requested get() = prefs.getBoolean("continuous", false)

    private fun allowed() = manager.areNotificationsEnabled() &&
        manager.getNotificationChannel("new-mail")?.importance != NotificationManager.IMPORTANCE_NONE &&
        manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    @Synchronized
    fun status() = JSONObject().put("continuous", requested).put("liveActive", active)
        .put("starting", starting).put("liveFailed", failed).put("alertsAllowed", allowed())

    @Synchronized
    fun start() {
        check(app.alertsEnabled && app.jobs.enabled && allowed())
        prefs.edit().putBoolean("continuous", true).apply()
        restore()
    }

    @Synchronized
    fun restore() {
        if (!requested || starting || active) return
        if (!app.alertsEnabled || !app.jobs.enabled || !allowed()) {
            ended(true)
            return
        }
        starting = true
        failed = false
        try {
            app.startForegroundService(service)
        } catch (_: RuntimeException) {
            ended(true)
        }
    }

    @Synchronized
    fun stop() {
        prefs.edit().putBoolean("continuous", false).apply()
        if (active || starting) app.stopService(service)
        ended(false)
    }

    @Synchronized
    fun started(): Boolean {
        starting = false
        active = requested && app.jobs.enabled && app.alertsEnabled && allowed()
        failed = requested && !active
        return active
    }

    @Synchronized
    fun ended(error: Boolean) {
        starting = false
        active = false
        failed = error
    }

    companion object { const val CHANNEL = "instant-mail" }
}

class RestoreMailListener : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            (context.applicationContext as WaftApplication).instant.restore()
        }
    }
}

// This service keeps a user-requested IMAP push subscription, not a periodic
// download loop. The existing Rust workers handle both live and cold starts.
class InstantMailService : Service() {
    private val app get() = application as WaftApplication
    private val connectivity get() = getSystemService(ConnectivityManager::class.java)
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var destroyed = false

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            app.instant.stop()
            stopSelf()
            return START_NOT_STICKY
        }
        if (callback != null) return START_STICKY
        try {
            val title = getString(R.string.waft_instant)
            val channel = InstantSession.CHANNEL
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(channel, title, NotificationManager.IMPORTANCE_LOW))
            val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            val stop = PendingIntent.getService(this, 0, Intent(this, InstantMailService::class.java)
                .setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
            val notification = Notification.Builder(this, channel)
                .setSmallIcon(R.drawable.waft_mail).setContentTitle(title).setContentIntent(open)
                .apply {
                    if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                }
                .setOngoing(true).setOnlyAlertOnce(true).setCategory(Notification.CATEGORY_SERVICE)
                .setShowWhen(false)
                .addAction(Notification.Action.Builder(null, getString(android.R.string.cancel), stop).build())
                .build()
            startForeground(44, notification)
            if (!app.instant.started()) {
                stopSelf()
                return START_NOT_STICKY
            }
            System.loadLibrary("waftmail_lib")
            val network = object : ConnectivityManager.NetworkCallback() {
                private var seen = false
                override fun onAvailable(network: Network) {
                    if (seen) app.mailNetworkChanged()
                    seen = true
                }
            }
            connectivity.registerDefaultNetworkCallback(network)
            callback = network
            executor.execute {
                if (!runCatching { app.listenForMail(app.dataDir.absolutePath) }.getOrDefault(false)) {
                    mainLooper.let { android.os.Handler(it).post { if (!destroyed) fail() } }
                }
            }
        } catch (_: RuntimeException) {
            fail()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    private fun fail() {
        app.instant.ended(true)
        stopSelf()
    }

    override fun onDestroy() {
        destroyed = true
        callback?.let { connectivity.unregisterNetworkCallback(it) }
        if (app.instant.active) app.instant.ended(false)
        super.onDestroy()
    }

    companion object {
        private const val STOP = "app.waftmail.android.STOP_INSTANT"
        private val executor = Executors.newSingleThreadExecutor()
    }
}
