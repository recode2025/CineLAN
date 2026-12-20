# Add project specific ProGuard rules here.
# Keep React Native WebRTC and CineCameraModule JNI/ReactMethod signatures
-keep class com.cinelan.cinecamera.** { *; }
-keep class com.oney.WebRTCModule.** { *; }
-keep class org.webrtc.** { *; }
