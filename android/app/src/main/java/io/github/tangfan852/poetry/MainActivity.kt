package io.github.tangfan852.poetry

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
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
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.ByteArrayInputStream
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private val executor = Executors.newSingleThreadExecutor()
    private var rootLayout: FrameLayout? = null
    private var webView: WebView? = null
    private var overlayView: LinearLayout? = null
    private var statusView: TextView? = null
    private var progressBar: ProgressBar? = null
    private var detailView: TextView? = null
    private var retryButton: Button? = null

    @Volatile
    private var apiServer: PoetryApiServer? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)

        val paperColor = Color.parseColor("#F6F1E7")
        val inkColor = Color.parseColor("#2C241D")
        val mutedColor = Color.parseColor("#6E6154")
        val cinnabarColor = Color.parseColor("#9E2A2B")

        val root = FrameLayout(this).apply {
            setBackgroundColor(paperColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        rootLayout = root

        // Handle Android 15/16/17 Edge-to-Edge system bars, cutouts, and IME soft keyboard cleanly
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
                        return WebResourceResponse(
                            "image/x-icon",
                            null,
                            204,
                            "No Content",
                            emptyMap(),
                            ByteArrayInputStream(ByteArray(0))
                        )
                    }
                    if (path.startsWith("/api/")) {
                        val srv = apiServer
                        return srv?.handle(uri) ?: WebResourceResponse(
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
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                        // Ignore if no external browser installed
                    }
                    return true
                }
            }
        }
        webView = wv
        root.addView(wv)

        val alreadyInstalled = DatabaseInstaller.isInstalled(applicationContext)

        // First-launch extraction progress overlay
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
        overlayView = overlay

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
            layoutParams = LinearLayout.LayoutParams(dp(58), dp(58)).apply {
                bottomMargin = dp(18)
            }
        }

        val titleView = TextView(this).apply {
            text = "中华古典诗词全库"
            setTextColor(inkColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
            gravity = Gravity.CENTER
        }

        val status = TextView(this).apply {
            text = if (alreadyInstalled) {
                "正在载入离线典籍…"
            } else {
                "首次启动正在解压 39 万首离线诗词典籍库…"
            }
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
            isIndeterminate = alreadyInstalled
            layoutParams = LinearLayout.LayoutParams(dp(260), dp(8))
        }
        progressBar = pBar

        val detail = TextView(this).apply {
            text = ""
            setTextColor(mutedColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(10)
            }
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
            ).apply {
                topMargin = dp(18)
            }
            setOnClickListener { startInitialization() }
        }
        retryButton = retry

        overlay.addView(sealView)
        overlay.addView(titleView)
        overlay.addView(status)
        overlay.addView(pBar)
        overlay.addView(detail)
        overlay.addView(retry)
        root.addView(overlay)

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
                    if (isFinishing || isDestroyed) return@evaluateJavascript
                    if (res == "true") return@evaluateJavascript
                    if (view.canGoBack()) {
                        view.goBack()
                    } else {
                        finish()
                    }
                }
            }
        })

        startInitialization()
    }

    private fun startInitialization() {
        val pBar = progressBar ?: return
        val status = statusView ?: return
        val detail = detailView ?: return
        val retry = retryButton ?: return
        val overlay = overlayView ?: return
        val wv = webView ?: return

        val alreadyInstalled = DatabaseInstaller.isInstalled(applicationContext)
        retry.visibility = View.GONE
        pBar.visibility = View.VISIBLE
        pBar.progress = 0
        pBar.isIndeterminate = alreadyInstalled
        status.text = if (alreadyInstalled) {
            "正在载入离线典籍…"
        } else {
            "首次启动正在解压 39 万首离线诗词典籍库…"
        }
        detail.text = ""

        executor.execute {
            try {
                val onProgress: (Long, Long) -> Unit = { written, total ->
                    val pct = if (total > 0) ((written * 100L) / total).toInt().coerceIn(0, 100) else 0
                    val writtenMb = written / (1024 * 1024)
                    val totalMb = total / (1024 * 1024)
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        pBar.isIndeterminate = false
                        pBar.progress = pct
                        detail.text = "${writtenMb} / ${totalMb} MB (${pct}%)"
                    }
                }

                var dbFile = DatabaseInstaller.ensureInstalled(applicationContext, onProgress)
                val server = try {
                    PoetryApiServer(dbFile)
                } catch (_: Exception) {
                    // Auto-recover once if an existing database file was corrupted
                    DatabaseInstaller.clearInstalled(applicationContext)
                    dbFile = DatabaseInstaller.ensureInstalled(applicationContext, onProgress)
                    PoetryApiServer(dbFile)
                }
                apiServer = server

                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    wv.loadUrl("https://$APP_HOST/index.html")
                    overlay.animate()
                        .alpha(0f)
                        .setDuration(240L)
                        .withEndAction {
                            if (!isFinishing && !isDestroyed) {
                                overlay.visibility = View.GONE
                            }
                        }
                        .start()
                }
            } catch (e: Exception) {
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

    @Suppress("DEPRECATION")
    private fun applySystemBarTheme(theme: String) {
        val (bgHex, isLight) = when (theme) {
            "ink" -> Pair("#161513", false)
            "celadon" -> Pair("#EEF3EE", true)
            else -> Pair("#F6F1E7", true)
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

    private fun serveStaticAsset(rawPath: String): WebResourceResponse {
        val cleanRel = if (rawPath == "/" || rawPath.isEmpty()) {
            "index.html"
        } else {
            rawPath.trimStart('/')
        }
        if (cleanRel.contains("..")) {
            return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
        return try {
            val stream = assets.open("www/$cleanRel")
            val mime = when {
                cleanRel.endsWith(".html") -> "text/html"
                cleanRel.endsWith(".css") -> "text/css"
                cleanRel.endsWith(".js") || cleanRel.endsWith(".mjs") -> "text/javascript"
                cleanRel.endsWith(".json") -> "application/json"
                cleanRel.endsWith(".svg") -> "image/svg+xml"
                cleanRel.endsWith(".png") -> "image/png"
                else -> "application/octet-stream"
            }
            WebResourceResponse(mime, "UTF-8", stream)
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

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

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
        fun getAppVersion(): String = "1.0.2"
    }

    companion object {
        private const val APP_HOST = "appassets.androidplatform.net"
    }
}
