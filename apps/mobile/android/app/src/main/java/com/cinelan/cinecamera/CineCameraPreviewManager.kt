package com.cinelan.cinecamera

import android.content.Context
import android.graphics.SurfaceTexture
import android.view.TextureView
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class CineCameraPreviewView(context: Context) : TextureView(context), TextureView.SurfaceTextureListener {
    init {
        surfaceTextureListener = this
    }

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        CineCamera2Controller.getInstance(context).attachPreviewTexture(surface)
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {}

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        CineCamera2Controller.getInstance(context).attachPreviewTexture(null)
        return true
    }

    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
}

class CineCameraPreviewManager : SimpleViewManager<CineCameraPreviewView>() {
    override fun getName(): String = "CineCameraPreview"

    override fun createViewInstance(reactContext: ThemedReactContext): CineCameraPreviewView {
        return CineCameraPreviewView(reactContext)
    }

    @ReactProp(name = "resizeMode")
    fun setResizeMode(view: CineCameraPreviewView, mode: String?) {
        // Default TextureView fills bounds cleanly
    }
}
