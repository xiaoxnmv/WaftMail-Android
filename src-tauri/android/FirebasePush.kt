package app.waftmail.android

import androidx.annotation.Keep
import com.google.android.gms.tasks.Tasks
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

/** Only compiled when a matching public Firebase Android configuration was supplied. */
internal object WaftPush {
    private const val PAIR = "waft.push.pair.v1"
    private val worker = Executors.newSingleThreadExecutor()
    private val keyPattern = Regex("[A-Za-z0-9_-]{43}")

    private fun entry(app: WaftApplication): JSONObject? {
        val value = app.loadCredential(PAIR, byteArrayOf()) ?: return null
        return try { JSONObject(value.decodeToString()) } finally { value.fill(0) }
    }

    private fun origin(text: String): String {
        val uri = URI(text)
        require(uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null &&
            uri.rawQuery == null && uri.rawFragment == null && (uri.path == "" || uri.path == "/"))
        return uri.toASCIIString().trimEnd('/')
    }

    private fun register(pair: JSONObject, fid: String?) {
        val endpoint = URI(origin(pair.getString("origin")) + "/v1/devices").toURL()
        val connection = endpoint.openConnection() as HttpsURLConnection
        try {
            connection.connectTimeout = 10000
            connection.readTimeout = 10000
            connection.instanceFollowRedirects = false
            connection.requestMethod = if (fid == null) "DELETE" else "POST"
            connection.setRequestProperty("Authorization", "Bearer " + pair.getString("key"))
            if (fid != null) {
                val body = JSONObject().put("fid", fid).toString().toByteArray()
                connection.setRequestProperty("Content-Type", "application/json")
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            check(connection.responseCode == 204)
        } finally {
            connection.disconnect()
        }
    }

    private fun currentFid(): String {
        Tasks.await(FirebaseMessaging.getInstance().register(), 25, TimeUnit.SECONDS)
        return Tasks.await(FirebaseInstallations.getInstance().id, 10, TimeUnit.SECONDS)
    }

    fun status(app: WaftApplication): String = entry(app)?.getString("origin") ?: ""

    @Synchronized
    fun pair(app: WaftApplication, url: String, secret: ByteArray) {
        val key = try { secret.decodeToString() } finally { secret.fill(0) }
        require(keyPattern.matches(key) && entry(app) == null)
        val pair = JSONObject().put("origin", origin(url)).put("key", key)
        val fid = currentFid()
        register(pair, fid)
        try {
            save(app, pair, fid)
        } catch (failure: Exception) {
            runCatching { register(pair, null) }
            throw failure
        }
    }

    private fun save(app: WaftApplication, pair: JSONObject, fid: String) {
        pair.put("fid", fid).put("updated", System.currentTimeMillis())
        app.saveCredential(PAIR, pair.toString().toByteArray())
    }

    @Synchronized
    fun disconnect(app: WaftApplication): Boolean {
        val pair = entry(app) ?: return true
        // Stop displaying hints locally even if the server is temporarily unavailable.
        app.removeCredential(PAIR, byteArrayOf())
        val removed = runCatching { register(pair, null) }.isSuccess
        runCatching { Tasks.await(FirebaseMessaging.getInstance().unregister(), 15, TimeUnit.SECONDS) }
        return removed
    }

    fun refresh(app: WaftApplication, rotated: String? = null) {
        worker.execute {
            runCatching {
                synchronized(this) {
                    val pair = entry(app) ?: return@synchronized
                    val fid = rotated ?: currentFid()
                    val age = System.currentTimeMillis() - pair.optLong("updated")
                    if (pair.optString("fid") != fid || age !in 0L..TimeUnit.DAYS.toMillis(7)) {
                        register(pair, fid)
                        save(app, pair, fid)
                    }
                }
            } // Retried on resume. Never log an HTTP error or a fid.
        }
    }
}

@Keep
class WaftMessagingService : FirebaseMessagingService() {
    override fun onRegistered(installationId: String) {
        WaftPush.refresh(application as WaftApplication, installationId)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val app = application as WaftApplication
        val id = message.data["eventId"] ?: return
        if (message.data["kind"] != "new-mail") return
        if (runCatching { WaftPush.status(app) }.getOrNull().isNullOrBlank()) return
        app.receiveRemote(id)
    }
}
