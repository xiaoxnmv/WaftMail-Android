package app.waftmail.android

// The default APK contains no Google runtime and never starts a remote registration.
internal object WaftPush {
    fun status(app: WaftApplication): String? = null
    fun pair(app: WaftApplication, origin: String, secret: ByteArray): Unit = error("Local build")
    fun disconnect(app: WaftApplication) = true
    fun refresh(app: WaftApplication) = Unit
}
