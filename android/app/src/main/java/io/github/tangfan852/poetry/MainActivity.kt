package io.github.tangfan852.poetry

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class MainActivity : AppCompatActivity() {

    private val executor = Executors.newSingleThreadExecutor()
    private val assetCache = ConcurrentHashMap<String, ByteArray>()
    private var rootLayout: FrameLayout? = null
    private var webView: WebView? = null
    private var overlayView: LinearLayout? = null
    private var statusView: TextView? = null
    private var progressBar: ProgressBar? = null
    private var detailView: TextView? = null
    private var retryButton: Button? = null

    @Volatile
    private var apiServer: PoetryApiServer? = null

    @Volatile
    private var serverReadyLatch = CountDownLatch(1)

    @Volatile
    private var indexHtmlTemplate: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        val installedDb = DatabaseInstaller.getInstalledDbOrNull(applicationContext)

        // Fast path: kick off <1ms read-only SQLite init in parallel BEFORE WebView constructs on UI thread
        if (installedDb != null) {
            executor.execute { initExistingDbFast(installedDb) }
        }

        val paperColor = Color.parseColor("#F6F1E7")
        val root = FrameLayout(this).apply {
            setBackgroundColor(paperColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        rootLayout = root

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            windowInsets
        }

        applySystemBarTheme("paper")

        val wv = WebView(this).apply {
            setBackgroundColor(paperColor)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                cacheMode = WebSettings.LOAD_DEFAULT
                textZoom = 100
            }
            addJavascriptInterface(AndroidJsBridge(this@MainActivity), "AndroidBridge")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val uri = request.url ?: return null
                    if (uri.scheme != "https" || uri.host != APP_HOST) return null
                    val path = uri.path ?: "/"
                    if (path == "/favicon.ico") {
                        return WebResourceResponse("image/x-icon", null, 204, "No Content", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                    }
                    if (path.startsWith("/api/")) {
                        serverReadyLatch.await(5, TimeUnit.SECONDS)
                        return apiServer?.handle(uri) ?: WebResourceResponse(
                            "application/json",
                            "UTF-8",
                            503,
                            "Initializing",
                            mapOf("Cache-Control" to "no-store"),
                            ByteArrayInputStream("{\"error\":\"Database initializing\"}".toByteArray(Charsets.UTF_8))
                        )
                    }
                    return serveStaticAsset(path)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val uri = request.url ?: return false
                    if (uri.host == APP_HOST) return false
                    openUriExternally(uri)
                    return true
                }
            }
        }
        webView = wv
        root.addView(wv)
        setContentView(root)
        ViewCompat.requestApplyInsets(root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val view = webView
                if (view == null || overlayView?.visibility == View.VISIBLE) {
                    finish()
                    return
                }
                view.evaluateJavascript(
                    "(typeof window.__handleAndroidBack === 'function') ? window.__handleAndroidBack() : false"
                ) { res ->
                    if (isFinishing || isDestroyed || res == "true") return@evaluateJavascript
                    if (view.canGoBack()) view.goBack() else finish()
                }
            }
        })

        if (installedDb != null) {
            // Instant launch: zero splash overlay, zero 240ms fade, pre-hydrated index.html on Frame 1
            wv.loadUrl("https://$APP_HOST/index.html")
        } else {
            ensureOverlayAttached()
            startFirstLaunchExtraction()
        }
    }

    private fun initExistingDbFast(dbFile: File) {
        try {
            apiServer = PoetryApiServer(dbFile)
        } catch (_: Exception) {
            apiServer = null
        } finally {
            serverReadyLatch.countDown()
        }
        if (apiServer == null) {
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    DatabaseInstaller.clearInstalled(applicationContext)
                    ensureOverlayAttached()
                    startFirstLaunchExtraction()
                }
            }
        }
    }

    private fun ensureOverlayAttached() {
        if (overlayView != null) {
            overlayView?.visibility = View.VISIBLE
            overlayView?.alpha = 1f
            return
        }
        val root = rootLayout ?: return
        val paperColor = Color.parseColor("#F6F1E7")
        val inkColor = Color.parseColor("#2C241D")
        val mutedColor = Color.parseColor("#6E6154")
        val cinnabarColor = Color.parseColor("#9E2A2B")

        val overlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(paperColor)
            val pad = dp(32)
            setPadding(pad, pad, pad, pad)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        val sealView = TextView(this).apply {
            text = "诗"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f)
            typeface = Typeface.SERIF
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                setColor(cinnabarColor)
                cornerRadius = dp(10).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(dp(58), dp(58)).apply { bottomMargin = dp(18) }
        }

        val titleView = TextView(this).apply {
            text = "中华古典诗词全库"
            setTextColor(inkColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
            gravity = Gravity.CENTER
        }

        val status = TextView(this).apply {
            text = "首次启动正在解压 39 万首离线诗词典籍库…"
            setTextColor(mutedColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(10)
                bottomMargin = dp(20)
            }
        }
        statusView = status

        val pBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            layoutParams = LinearLayout.LayoutParams(dp(260), dp(8))
        }
        progressBar = pBar

        val detail = TextView(this).apply {
            setTextColor(mutedColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        detailView = detail

        val retry = Button(this).apply {
            text = "重试初始化"
            setTextColor(Color.WHITE)
            isAllCaps = false
            background = GradientDrawable().apply {
                setColor(cinnabarColor)
                cornerRadius = dp(8).toFloat()
            }
            setPadding(dp(22), dp(8), dp(22), dp(8))
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(18) }
            setOnClickListener { startFirstLaunchExtraction() }
        }
        retryButton = retry

        overlay.addView(sealView)
        overlay.addView(titleView)
        overlay.addView(status)
        overlay.addView(pBar)
        overlay.addView(detail)
        overlay.addView(retry)
        root.addView(overlay)
        overlayView = overlay
    }

    private fun startFirstLaunchExtraction() {
        val pBar = progressBar ?: return
        val status = statusView ?: return
        val detail = detailView ?: return
        val retry = retryButton ?: return
        val overlay = overlayView ?: return
        val wv = webView ?: return

        serverReadyLatch = CountDownLatch(1)
        retry.visibility = View.GONE
        pBar.visibility = View.VISIBLE
        pBar.progress = 0
        status.text = "首次启动正在解压 39 万首离线诗词典籍库…"
        detail.text = ""

        executor.execute {
            try {
                val onProgress: (Long, Long) -> Unit = { written, total ->
                    val pct = if (total > 0) ((written * 100L) / total).toInt().coerceIn(0, 100) else 0
                    val writtenMb = written / (1024 * 1024)
                    val totalMb = total / (1024 * 1024)
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) {
                            pBar.progress = pct
                            detail.text = "${writtenMb} / ${totalMb} MB (${pct}%)"
                        }
                    }
                }

                val dbFile = DatabaseInstaller.ensureInstalled(applicationContext, onProgress)
                apiServer = PoetryApiServer(dbFile)
                serverReadyLatch.countDown()

                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    wv.loadUrl("https://$APP_HOST/index.html")
                    overlay.visibility = View.GONE
                }
            } catch (e: Exception) {
                serverReadyLatch.countDown()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    pBar.visibility = View.GONE
                    retry.visibility = View.VISIBLE
                    if (e is DatabaseInstaller.InsufficientSpaceException) {
                        val availMb = e.availableBytes / (1024 * 1024)
                        val reqMb = e.requiredBytes / (1024 * 1024)
                        status.text = "手机可用存储空间不足（当前剩余 ${availMb} MB，需约 ${reqMb} MB）"
                        detail.text = "清理空间后点击下方按钮重试"
                    } else {
                        status.text = "离线诗词库初始化遇到异常，请点击重试"
                        detail.text = "${e.javaClass.simpleName}: ${e.message ?: "unknown error"}"
                    }
                }
            }
        }
    }

    private fun serveStaticAsset(rawPath: String): WebResourceResponse {
        val cleanRel = if (rawPath == "/" || rawPath.isEmpty()) "index.html" else rawPath.trimStart('/')
        if (cleanRel.contains("..")) {
            return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
        return try {
            if (cleanRel == "index.html") {
                var tpl = indexHtmlTemplate
                if (tpl == null) {
                    tpl = assets.open("www/index.html").bufferedReader(Charsets.UTF_8).use { it.readText() }
                    indexHtmlTemplate = tpl
                }
                serverReadyLatch.await(5, TimeUnit.SECONDS)
                val bootScript = apiServer?.buildBootPayloadJson(APP_VERSION)
                val html = if (bootScript != null) {
                    tpl.replace("</head>", "<script>window.__BOOT__=$bootScript;</script></head>")
                } else {
                    tpl
                }
                return WebResourceResponse(
                    "text/html",
                    "UTF-8",
                    200,
                    "OK",
                    mapOf("Cache-Control" to "no-store"),
                    ByteArrayInputStream(html.toByteArray(Charsets.UTF_8))
                )
            }

            val mime = when {
                cleanRel.endsWith(".css") -> "text/css"
                cleanRel.endsWith(".js") || cleanRel.endsWith(".mjs") -> "text/javascript"
                cleanRel.endsWith(".json") -> "application/json"
                cleanRel.endsWith(".svg") -> "image/svg+xml"
                cleanRel.endsWith(".png") -> "image/png"
                else -> "application/octet-stream"
            }

            if (cleanRel == "styles.css" || cleanRel == "app.js" || cleanRel == "rare-pinyin.js") {
                val cached = assetCache.getOrPut(cleanRel) {
                    assets.open("www/$cleanRel").use { it.readBytes() }
                }
                return WebResourceResponse(mime, "UTF-8", ByteArrayInputStream(cached))
            }

            WebResourceResponse(mime, "UTF-8", assets.open("www/$cleanRel"))
        } catch (_: Exception) {
            WebResourceResponse(
                "text/plain",
                "UTF-8",
                404,
                "Not Found",
                emptyMap(),
                ByteArrayInputStream("Not Found".toByteArray(Charsets.UTF_8))
            )
        }
    }

    internal fun openUriExternally(uri: Uri) {
        val scheme = uri.scheme?.lowercase() ?: return
        if (scheme != "https" && scheme != "http") return
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            try {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
            } catch (_: Exception) {
                Toast.makeText(this, "未找到可打开外部链接的系统浏览器", Toast.LENGTH_SHORT).show()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun applySystemBarTheme(theme: String) {
        val (bgHex, isLight) = when (theme) {
            "ink" -> Pair("#141312", false)
            "celadon" -> Pair("#E8F0EA", true)
            "indigo" -> Pair("#EAEFF5", true)
            else -> Pair("#F4EEE1", true)
        }
        val bgColor = Color.parseColor(bgHex)
        rootLayout?.setBackgroundColor(bgColor)
        webView?.setBackgroundColor(bgColor)
        window.statusBarColor = bgColor
        window.navigationBarColor = bgColor
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = isLight
            isAppearanceLightNavigationBars = isLight
        }
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    override fun onResume() {
        super.onResume()
        webView?.onResume()
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        webView?.let { wv ->
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.stopLoading()
            wv.destroy()
        }
        webView = null
        executor.shutdownNow()
        try {
            apiServer?.close()
        } catch (_: Exception) {
        }
        apiServer = null
        super.onDestroy()
    }

    private class AndroidJsBridge(private val activity: MainActivity) {
        @JavascriptInterface
        fun copyText(text: String) {
            val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("poem", text))
        }

        @JavascriptInterface
        fun setThemeMode(theme: String) {
            activity.runOnUiThread {
                if (!activity.isFinishing && !activity.isDestroyed) {
                    activity.applySystemBarTheme(theme)
                }
            }
        }

        @JavascriptInterface
        fun openExternalUrl(url: String) {
            try {
                activity.openUriExternally(Uri.parse(url))
            } catch (_: Exception) {
            }
        }

        @JavascriptInterface
        fun saveImageDataUrl(dataUrl: String, fileName: String): Boolean {
            return try {
                val commaIdx = dataUrl.indexOf(',')
                if (commaIdx < 0) return false
                val bytes = Base64.decode(dataUrl.substring(commaIdx + 1), Base64.DEFAULT)
                val rawName = fileName.ifBlank { "poem_card_${System.currentTimeMillis()}.png" }
                val cleanName = rawName.replace(Regex("[\\\\/:*?\"<>|\\s\\u0000-\\u001F]+"), "_").trim('_', '.').ifBlank {
                    "poem_card_${System.currentTimeMillis()}.png"
                }.let { if (it.endsWith(".png", ignoreCase = true)) it else "$it.png" }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, cleanName)
                        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/中华古典诗词全库")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val resolver = activity.contentResolver
                    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
                    try {
                        val out = resolver.openOutputStream(uri) ?: run {
                            resolver.delete(uri, null, null)
                            return false
                        }
                        out.use { it.write(bytes) }
                        values.clear()
                        values.put(MediaStore.Images.Media.IS_PENDING, 0)
                        resolver.update(uri, values, null, null)
                        true
                    } catch (_: Exception) {
                        try { resolver.delete(uri, null, null) } catch (_: Exception) {}
                        false
                    }
                } else {
                    val outFile = File(activity.getExternalFilesDir(Environment.DIRECTORY_PICTURES), cleanName)
                    outFile.outputStream().use { it.write(bytes) }
                    true
                }
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun getAppVersion(): String = APP_VERSION
    }

    companion object {
        private const val APP_HOST = "appassets.androidplatform.net"
        private const val APP_VERSION = "1.0.7"
    }
}
