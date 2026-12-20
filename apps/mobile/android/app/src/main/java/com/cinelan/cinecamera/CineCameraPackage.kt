package com.cinelan.cinecamera

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class CineCameraPackage : ReactPackage {
    @Deprecated("Migrate to BaseReactPackage")
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(
            CineCameraModule(reactContext),
            CineLanServerModule(reactContext),
        )

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(CineCameraPreviewManager())
}
