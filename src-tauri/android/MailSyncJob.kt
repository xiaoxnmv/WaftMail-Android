package app.waftmail.android

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/** Platform-owned, persisted scheduling also works in builds without Google services. */
internal class MailSchedule(private val app: WaftApplication) {
    private val prefs = app.getSharedPreferences("mail_schedule", Context.MODE_PRIVATE)
    private val scheduler = app.getSystemService(JobScheduler::class.java)
    private val service = ComponentName(app, MailSyncJob::class.java)
    val enabled get() = prefs.getBoolean("enabled", true)
    private val minutes get() = prefs.getInt("minutes", 15)
    private val wifi get() = prefs.getBoolean("wifi", false)
    private val live get() = prefs.getBoolean("live", true)
    private val excluded get() = prefs.getStringSet("excluded", emptySet()).orEmpty()
    val running = AtomicReference<JobParameters?>()

    private fun job(id: Int): JobInfo.Builder {
        val builder = JobInfo.Builder(id, service)
        if (wifi && android.os.Build.VERSION.SDK_INT >= 28) {
            builder.setRequiredNetwork(android.net.NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build())
        } else builder.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        return builder
    }

    @Synchronized
    fun ensure(replace: Boolean = false): Boolean = runCatching {
        if (!enabled || replace) {
            scheduler.cancel(ONCE)
            scheduler.cancel(PERIODIC)
        }
        if (!enabled || scheduler.getPendingJob(PERIODIC) != null) true
        else scheduler.schedule(job(PERIODIC).setPeriodic(minutes * 60000L).setPersisted(true).build()) ==
            JobScheduler.RESULT_SUCCESS
    }.getOrDefault(false)

    @Synchronized
    fun request(): Boolean = runCatching {
        enabled && (scheduler.getPendingJob(ONCE) != null ||
            scheduler.schedule(job(ONCE).setMinimumLatency(0).build()) == JobScheduler.RESULT_SUCCESS)
    }.getOrDefault(false)

    fun allowed(mode: String, account: String): Boolean {
        if (mode == "live" && app.foreground.get() != null) return true
        if (mode == "listenerRunning") return app.instant.active
        if (mode == "scheduled" && running.get() == null) return false
        if (mode == "listener" && !app.instant.active) return false
        if (!enabled || (mode == "live" && !live && !app.instant.active) || account in excluded) return false
        if (!wifi) return true
        val network = app.getSystemService(ConnectivityManager::class.java)
        return network.getNetworkCapabilities(network.activeNetwork)
            ?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
    }

    @Synchronized
    fun settings(action: String, data: ByteArray): JSONObject {
        when (action) {
            "save" -> {
                val json = JSONObject(data.decodeToString())
                val interval = json.getInt("minutes")
                require(interval in listOf(15, 30, 60, 120))
                val ids = json.getJSONArray("excluded")
                val blocked = (0 until ids.length()).map { ids.getString(it) }.toSet()
                check(prefs.edit().putBoolean("enabled", json.getBoolean("enabled"))
                    .putBoolean("live", json.getBoolean("live")).putBoolean("wifi", json.getBoolean("wifi"))
                    .putInt("minutes", interval).putStringSet("excluded", blocked).commit())
                if (!enabled) app.instant.stop()
                check(ensure(true))
            }
            "battery" -> app.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            "retry" -> check(request())
            "startLive" -> {
                check(enabled && app.foreground.get() != null)
                app.instant.start()
            }
            "stopLive" -> app.instant.stop()
        }
        val network = app.getSystemService(ConnectivityManager::class.java)
        val caps = network.getNetworkCapabilities(network.activeNetwork)
        return app.instant.status()
            .put("online", caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true)
            .put("onWifi", caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true)
            .put("enabled", enabled).put("wifi", wifi).put("live", live)
            .put("minutes", minutes).put("excluded", JSONArray(excluded))
            .put("scheduled", scheduler.getPendingJob(PERIODIC) != null)
            .put("pending", running.get() != null || scheduler.getPendingJob(ONCE) != null)
            .put("last", prefs.getLong("last", 0)).put("result", prefs.getInt("result", 0))
            .put("failures", JSONArray(prefs.getString("failures", null) ?: "[]"))
    }

    fun finished(result: Int) {
        val now = System.currentTimeMillis()
        val update = prefs.edit().putLong("last", now).putInt("result", result)
        if (result < 0) {
            // No mail content, server diagnostics or account identifiers in the history.
            val previous = JSONArray(prefs.getString("failures", null) ?: "[]")
            val recent = JSONArray().put(now)
            for (i in 0 until minOf(4, previous.length())) recent.put(previous.getLong(i))
            update.putString("failures", recent.toString())
        }
        update.apply()
    }

    companion object {
        const val PERIODIC = 41501
        const val ONCE = 41502
    }
}

class MailSyncJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val app = application as WaftApplication
        val jobs = app.jobs
        if (!jobs.running.compareAndSet(null, params)) return false
        executor.execute {
            val result = runCatching {
                if (!jobs.allowed("scheduled", "")) -1 else {
                    System.loadLibrary("waftmail_lib")
                    app.receiveScheduled(app.dataDir.absolutePath)
                }
            }.getOrDefault(-1)
            Handler(Looper.getMainLooper()).post {
                if (jobs.running.compareAndSet(params, null)) {
                    jobs.finished(result)
                    if (result != 0) app.foreground.get()?.showSyncedMail()
                    jobFinished(params, result < 0)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        val jobs = (application as WaftApplication).jobs
        val active = jobs.running.get() ?: return false
        if (active.jobId != params.jobId) return false
        return jobs.running.compareAndSet(active, null)
    }

    companion object {
        private val executor = Executors.newSingleThreadExecutor()
    }
}
