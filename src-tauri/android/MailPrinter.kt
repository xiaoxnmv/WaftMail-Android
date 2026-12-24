package app.waftmail.android

import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** Own a single document until the system finishes or cancels its print preview. */
internal class MailPrinter(private val activity: MainActivity) {
    private var document: WebView? = null
    private var loading: CompletableFuture<Boolean>? = null

    private fun foreground() = !activity.isDestroyed && !activity.isFinishing &&
        (activity.application as WaftApplication).foreground.get() === activity

    // JNI calls from a blocking worker. WebView and PrintManager run only on the main thread.
    fun preview(html: String) {
        val result = CompletableFuture<Boolean>()
        activity.runOnUiThread {
            if (!foreground() || document != null || result.isDone) {
                result.complete(false)
                return@runOnUiThread
            }
            loading = result
            try {
                // Separate from the application WebView: no Tauri bridge, scripts, file or network access.
                val view = WebView(activity)
                document = view
                with(view.settings) {
                    javaScriptEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    blockNetworkLoads = true
                    cacheMode = WebSettings.LOAD_NO_CACHE
                }
                view.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

                    override fun onPageFinished(view: WebView, url: String?) {
                        if (view !== document || loading !== result) return
                        if (!foreground() || result.isDone) return close()
                        try {
                            // Keep mail subjects and account addresses out of the system job list.
                            val manager = checkNotNull(activity.getSystemService(PrintManager::class.java))
                            val adapter = view.createPrintDocumentAdapter("Waft.pdf")
                            checkNotNull(manager.print("Waft", Job(view, adapter), PrintAttributes.Builder().build()))
                            loading = null
                            result.complete(true)
                        } catch (_: Exception) {
                            close()
                        }
                    }
                }
                view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
            } catch (_: Exception) {
                close()
            }
        }
        try {
            check(result.get(25, TimeUnit.SECONDS))
        } finally {
            if (result.cancel(false)) activity.runOnUiThread { if (loading === result) close() }
        }
    }

    private inner class Job(
        private val view: WebView,
        private val adapter: PrintDocumentAdapter,
    ) : PrintDocumentAdapter() {
        override fun onStart() = adapter.onStart()
        override fun onLayout(old: PrintAttributes?, new: PrintAttributes, cancel: CancellationSignal,
                              callback: LayoutResultCallback, extras: Bundle?) =
            adapter.onLayout(old, new, cancel, callback, extras)

        override fun onWrite(pages: Array<out PageRange>, destination: ParcelFileDescriptor,
                             cancel: CancellationSignal, callback: WriteResultCallback) =
            adapter.onWrite(pages, destination, cancel, callback)

        override fun onFinish() {
            try { adapter.onFinish() } finally {
                if (view === document) close()
            }
        }
    }

    fun close() {
        loading?.complete(false)
        loading = null
        val old = document
        document = null
        old?.destroy()
    }
}
