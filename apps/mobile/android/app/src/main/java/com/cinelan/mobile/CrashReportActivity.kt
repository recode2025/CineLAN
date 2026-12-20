package com.cinelan.mobile

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/**
 * Isolated crash-report screen (`:crash` process) so any native Java/Kotlin uncaught
 * exception on Android displays the exact stack trace on-screen with a Copy button,
 * instead of silently closing to the launcher.
 */
class CrashReportActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val trace = intent.getStringExtra(EXTRA_TRACE) ?: "未知异常（无堆栈信息）"

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#09090b"))
            setPadding(42, 96, 42, 56)
        }

        val title = TextView(this).apply {
            text = "CineLAN Android 原生闪退日志"
            setTextColor(Color.parseColor("#ef4444"))
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, 20)
        }
        root.addView(title)

        val hint = TextView(this).apply {
            text = "请复制或截图下方报错发给开发者，即可精准定位修复："
            setTextColor(Color.parseColor("#a1a1aa"))
            textSize = 13f
            setPadding(0, 0, 0, 20)
        }
        root.addView(hint)

        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#121215"))
            setPadding(24, 24, 24, 24)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        val body = TextView(this).apply {
            text = trace
            setTextColor(Color.parseColor("#f4f4f5"))
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
        }
        scroll.addView(body)
        root.addView(scroll)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 24, 0, 0)
        }
        val copyBtn = Button(this).apply {
            text = "复制日志"
            setOnClickListener {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                cm?.setPrimaryClip(ClipData.newPlainText("CineLAN Crash", trace))
                Toast.makeText(this@CrashReportActivity, "已复制到剪贴板", Toast.LENGTH_SHORT).show()
            }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val restartBtn = Button(this).apply {
            text = "重启应用"
            setOnClickListener {
                val launch = packageManager.getLaunchIntentForPackage(packageName)
                if (launch != null) {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                    startActivity(launch)
                }
                finish()
            }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        btnRow.addView(copyBtn)
        btnRow.addView(restartBtn)
        root.addView(btnRow)

        setContentView(root)
    }

    companion object {
        const val EXTRA_TRACE = "cinelan_crash_trace"
    }
}
