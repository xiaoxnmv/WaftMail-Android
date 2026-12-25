package app.waftmail.android

import android.os.Bundle
import android.net.Uri
import android.content.Intent
import androidx.activity.result.contract.ActivityResultContracts
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.lang.ref.WeakReference
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding

class MainActivity : TauriActivity() {
    internal val mailPrinter = MailPrinter(this)
    private var browser: WeakReference<android.webkit.WebView>? = null

    override fun onWebViewCreate(webView: android.webkit.WebView) {
        super.onWebViewCreate(webView)
        browser = WeakReference(webView)
    }

    internal fun refreshInbox() {
        runOnUiThread {
            browser?.get()?.evaluateJavascript("window.dispatchEvent(new Event('waftmail:push'))", null)
        }
    }

    internal fun showSyncedMail() {
        runOnUiThread {
            browser?.get()?.evaluateJavascript("window.dispatchEvent(new Event('waftmail:synced'))", null)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        (application as WaftApplication).receiveTap(intent)
        browser?.get()?.evaluateJavascript("window.dispatchEvent(new Event('waftmail:notification'))", null)
    }

    private val pendingSave = AtomicReference<CompletableFuture<Uri?>?>()
    private val document = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        pendingSave.getAndSet(null)?.complete(if (it.resultCode == RESULT_OK) it.data?.data else null)
    }

    // Only called from a Rust blocking worker, never the activity thread.
    fun createDocument(name: String, mime: String): Uri? {
        val reply = CompletableFuture<Uri?>()
        check(pendingSave.compareAndSet(null, reply))
        runOnUiThread {
            try {
                document.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(mime).putExtra(Intent.EXTRA_TITLE, name))
            } catch (error: Exception) {
                pendingSave.getAndSet(null)?.completeExceptionally(error)
            }
        }
        return try { reply.get(10, TimeUnit.MINUTES) } finally { pendingSave.compareAndSet(reply, null) }
    }

    override fun onResume() {
        super.onResume()
        val app = application as WaftApplication
        app.foreground = WeakReference(this)
        app.jobs.ensure()
        app.instant.restore()
        WaftPush.refresh(app)
    }

    override fun onPause() {
        (application as WaftApplication).foreground.clear()
        super.onPause()
    }

    override fun onDestroy() {
        pendingSave.getAndSet(null)?.complete(null)
        mailPrinter.close()
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        (application as WaftApplication).receiveTap(intent)
        super.onCreate(savedInstanceState)
        // Apply insets once around the webview, including modals rendered into portals.
        val root = findViewById<android.view.View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.updatePadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(root)
    }
}
