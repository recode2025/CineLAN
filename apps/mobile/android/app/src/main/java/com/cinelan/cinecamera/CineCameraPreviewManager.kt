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

    private fun applyTransform(viewW: Int, viewH: Int) {
        if (viewW <= 0 || viewH <= 0) return
        try {
            val ctrl = CineCamera2Controller.getInstance(context)
            val matrix = ctrl.computeCenterCropTransform(viewW, viewH, ctrl.getCurrentPreviewBufferSize())
            setTransform(matrix)
        } catch (_: Exception) {
            // Ignore transient transform errors while surface tears down
        }
    }

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        CineCamera2Controller.getInstance(context).attachPreviewTexture(surface, width, height) { _ ->
            applyTransform(getWidth(), getHeight())
        }
        applyTransform(width, height)
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
        CineCamera2Controller.getInstance(context).updatePreviewViewSize(width, height)
        applyTransform(width, height)
    }

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        CineCamera2Controller.getInstance(context).attachPreviewTexture(null, 0, 0)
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
        // Aspect-fill transform matrix is always applied in CineCameraPreviewView
    }
}
