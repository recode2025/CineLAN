package com.cinelan.mobile

import android.app.Application
import android.content.Intent
import android.os.Build
import android.os.Process
import com.cinelan.cinecamera.CineCameraPackage
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import kotlin.system.exitProcess

class MainApplication : Application(), ReactApplication {
    override val reactHost: ReactHost by lazy {
        getDefaultReactHost(
            context = applicationContext,
            packageList = PackageList(this).packages.apply {
                add(CineCameraPackage())
            },
        )
    }

    override fun onCreate() {
        installCrashReporter()
        super.onCreate()
        loadReactNative(this)
    }

    private fun installCrashReporter() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                val sw = StringWriter()
                sw.appendLine("Device: ${Build.MANUFACTURER} ${Build.MODEL}")
                sw.appendLine("Android: ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})")
                sw.appendLine("ABIs: ${Build.SUPPORTED_ABIS.joinToString()}")
                sw.appendLine("Thread: ${thread.name}")
                sw.appendLine("---")
                throwable.printStackTrace(PrintWriter(sw))
                val trace = sw.toString().take(12000)

                try {
                    File(filesDir, "last_crash.txt").writeText(trace, Charsets.UTF_8)
                } catch (_: Exception) {
                }

                val intent = Intent(this, CrashReportActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                    putExtra(CrashReportActivity.EXTRA_TRACE, trace)
                }
                startActivity(intent)
                Process.killProcess(Process.myPid())
                exitProcess(1)
            } catch (_: Exception) {
                previous?.uncaughtException(thread, throwable)
            }
        }
    }
}
