package app.waftmail.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONObject

// A session is deliberately not persisted. Only a visible activity can request one.
// The Rust account workers already own IMAP IDLE, polling, retries and deduplication.
internal class InstantSession(private val app: WaftApplication) {
    private val service get() = Intent(app, InstantMailService::class.java)
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private var starting = false
    private var failed = false
    @Volatile private var deadline = 0L
    val active get() = SystemClock.elapsedRealtime() < deadline

    private fun allowed() = manager.areNotificationsEnabled() &&
        manager.getNotificationChannel("new-mail")?.importance != NotificationManager.IMPORTANCE_NONE &&
        manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    @Synchronized
    fun status(): JSONObject {
        val remaining = deadline - SystemClock.elapsedRealtime()
        return JSONObject().put("liveUntil", if (remaining > 0) System.currentTimeMillis() + remaining else 0L)
            .put("starting", starting).put("liveFailed", failed).put("alertsAllowed", allowed())
    }

    @Synchronized
    fun start(minutes: Int) {
        require(minutes in listOf(30, 60, 180, 360))
        if (starting || active) return
        check(allowed())
        failed = false
        starting = true
        try {
            app.startForegroundService(service.putExtra("minutes", minutes))
        } catch (e: RuntimeException) {
            ended(true)
        }
    }

    @Synchronized
    fun stop() {
        if (active || starting) app.stopService(service)
        ended(false)
    }

    @Synchronized
    fun started(until: Long): Boolean {
        if (!starting) return false
        starting = false
        deadline = until
        return true
    }

    @Synchronized
    fun ended(error: Boolean) {
        starting = false
        deadline = 0
        failed = error
    }

    companion object { const val CHANNEL = "instant-mail" }
}

class InstantMailService : Service() {
    private val session get() = (application as WaftApplication).instant
    private val handler = Handler(Looper.getMainLooper())
    private var until = 0L
    private val expire = object : Runnable {
        override fun run() {
            val left = until - SystemClock.elapsedRealtime()
            if (left <= 0) finishSession() else handler.postDelayed(this, minOf(left, 60000L))
        }
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val minutes = intent?.getIntExtra("minutes", 0) ?: 0
        if (minutes == 0) {
            finishSession()
            return START_NOT_STICKY
        }
        val duration = minutes * 60000L
        try {
            val title = getString(R.string.waft_instant)
            val channel = InstantSession.CHANNEL
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(channel, title, NotificationManager.IMPORTANCE_LOW))
            val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            val stop = PendingIntent.getService(this, 0, Intent(this, InstantMailService::class.java)
                .setAction("app.waftmail.android.STOP_INSTANT"), PendingIntent.FLAG_IMMUTABLE)
            val notification = Notification.Builder(this, channel)
                .setSmallIcon(R.drawable.waft_mail).setContentTitle(title).setContentIntent(open)
                .apply {
                    if (android.os.Build.VERSION.SDK_INT >= 31) {
                        setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                    }
                }
                .setOngoing(true).setOnlyAlertOnce(true).setCategory(Notification.CATEGORY_SERVICE)
                .setWhen(System.currentTimeMillis() + duration).setUsesChronometer(true).setChronometerCountDown(true)
                .addAction(Notification.Action.Builder(null, getString(android.R.string.cancel), stop).build())
                .build()
            startForeground(44, notification)
            until = SystemClock.elapsedRealtime() + duration
            if (session.started(until)) handler.post(expire) else finishSession()
        } catch (_: RuntimeException) {
            finishSession(true)
        }
        return START_NOT_STICKY
    }

    // Android 15+ can exhaust the dataSync allowance before the selected end time.
    override fun onTimeout(startId: Int, fgsType: Int) = finishSession(true)

    private fun finishSession(error: Boolean = false) {
        handler.removeCallbacks(expire)
        session.ended(error)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        handler.removeCallbacks(expire)
        if (session.active) session.ended(false)
        super.onDestroy()
    }
}
