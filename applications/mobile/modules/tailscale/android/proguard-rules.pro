# gomobile: Go calls these Java classes and methods through JNI by name.
-keep class go.** { *; }
-keep class tsrelay.** { *; }
-keep class * implements tsrelay.StatusListener { *; }
