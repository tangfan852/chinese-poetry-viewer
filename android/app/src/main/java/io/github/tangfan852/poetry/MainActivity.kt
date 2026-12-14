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
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowInsetsControllerCompat
import java.io.ByteArrayInputStream
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private val executor = Executors.newSingleThreadExecutor()
    private var webView: WebView? = null
    @Volatile
    private var apiServer: PoetryApiServer? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val paperColor = Color.parseColor("#F6F1E7")
        val inkColor = Color.parseColor("#2C241D")
        val mutedColor = Color.parseColor("#6E6154")
        val cinnabarColor = Color.parseColor("#9E2A2B")

        window.statusBarColor = paperColor
        window.navigationBarColor = paperColor
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = true
            isAppearanceLightNavigationBars = true
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(paperColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        val wv = WebView(this).apply {
            setBackgroundColor(paperColor)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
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

        val statusView = TextView(this).apply {
            text = if (DatabaseInstaller.isInstalled(applicationContext)) {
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

        val progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            isIndeterminate = DatabaseInstaller.isInstalled(applicationContext)
            layoutParams = LinearLayout.LayoutParams(dp(260), dp(8))
        }

        val detailView = TextView(this).apply {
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

        overlay.addView(sealView)
        overlay.addView(titleView)
        overlay.addView(statusView)
        overlay.addView(progressBar)
        overlay.addView(detailView)
        root.addView(overlay)

        setContentView(root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val view = webView
                if (view == null) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    return
                }
                view.evaluateJavascript(
                    "(typeof window.__handleAndroidBack === 'function') ? window.__handleAndroidBack() : false"
                ) { res ->
                    if (res == "true") return@evaluateJavascript
                    if (view.canGoBack()) {
                        view.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })

        executor.execute {
            try {
                val dbFile = DatabaseInstaller.ensureInstalled(applicationContext) { written, total ->
                    val pct = if (total > 0) ((written * 100L) / total).toInt() else 0
                    val writtenMb = written / (1024 * 1024)
                    val totalMb = total / (1024 * 1024)
                    runOnUiThread {
                        progressBar.isIndeterminate = false
                        progressBar.progress = pct
                        detailView.text = "${writtenMb} / ${totalMb} MB (${pct}%)"
                    }
                }
                val server = PoetryApiServer(dbFile)
                apiServer = server
                runOnUiThread {
                    wv.loadUrl("https://$APP_HOST/index.html")
                    overlay.animate()
                        .alpha(0f)
                        .setDuration(240L)
                        .withEndAction { overlay.visibility = View.GONE }
                        .start()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    progressBar.visibility = View.GONE
                    statusView.text = "离线诗词库初始化失败，请检查手机剩余存储空间（需约 350 MB）"
                    detailView.text = e.message ?: ""
                }
            }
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

    override fun onDestroy() {
        webView?.destroy()
        webView = null
        executor.shutdownNow()
        try {
            apiServer?.close()
        } catch (_: Exception) {
        }
        apiServer = null
        super.onDestroy()
    }

    private class AndroidJsBridge(private val context: Context) {
        @JavascriptInterface
        fun copyText(text: String) {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("poem", text))
        }

        @JavascriptInterface
        fun getAppVersion(): String = "1.0.0"
    }

    companion object {
        private const val APP_HOST = "appassets.androidplatform.net"
    }
}
