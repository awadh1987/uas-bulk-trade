# Capacitor Core & Plugins (Reflection Bridge)
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.annotation.PluginMethod <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

# Preserve Flavor BuildConfig metadata (APPLICATION_ID, DEFAULT_SERVER_URL, PORTAL_FLAVOR)
-keep class com.uas.accounting.BuildConfig { *; }

# Preserve WebView & JS Bridge Annotations
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-dontwarn com.getcapacitor.**
-dontwarn org.apache.cordova.**
