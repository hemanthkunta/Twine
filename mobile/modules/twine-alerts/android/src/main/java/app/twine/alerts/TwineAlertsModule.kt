package app.twine.alerts

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import expo.modules.kotlin.Promise
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal class Alerts(private val ctx: Context) {
  private val channel = "default"
  private val manager get() = ctx.getSystemService(NotificationManager::class.java)
  private val prefs get() = ctx.getSharedPreferences("twine_alerts", Context.MODE_PRIVATE)

  fun allowed(): Boolean {
    if (!manager.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(
        NotificationChannel(channel, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
          setShowBadge(true)
        }
      )
      return manager.getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE
    }
    return true
  }

  @Suppress("DEPRECATION")
  fun post(test: Boolean, count: Int): Boolean {
    if (!allowed()) return false
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return false
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(ctx, channel)
      else Notification.Builder(ctx).setDefaults(Notification.DEFAULT_ALL)
    val notification = builder
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle(if (test) "Twine test notification" else "Twine")
      .setContentText(if (test) "This alert was scheduled on this device." else "You have a new message")
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setNumber(count.coerceAtLeast(1))
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setContentIntent(PendingIntent.getActivity(ctx, 0, launch, PendingIntent.FLAG_IMMUTABLE))
      .build()
    manager.notify(if (test) "twine-local-test" else "twine-live", 1, notification)
    return true
  }

}

class TwineAlertsModule : Module() {
  private val handler = Handler(Looper.getMainLooper())
  private val ctx: Context get() = checkNotNull(appContext.reactContext).applicationContext
  private val manager get() = ctx.getSystemService(NotificationManager::class.java)
  private val prefs get() = ctx.getSharedPreferences("twine_alerts", Context.MODE_PRIVATE)
  private fun allowed() = Alerts(ctx).allowed()
  private fun post(test: Boolean, count: Int) = Alerts(ctx).post(test, count)
  override fun definition() = ModuleDefinition {
    Name("TwineAlerts")
    AsyncFunction("currentLocation") { promise: Promise ->
      val service = ctx.getSystemService(LocationManager::class.java)
      val handler = Handler(Looper.getMainLooper())
      handler.post {
        val listener = object : LocationListener, Runnable {
          private var done = false
          override fun run() = finish(null)
          override fun onLocationChanged(location: Location) = finish(location)
          override fun onProviderDisabled(provider: String) = finish(null)
          override fun onProviderEnabled(provider: String) {}
          @Deprecated("Legacy location callback")
          override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) {}
          fun finish(location: Location?) {
            if (done) return
            done = true
            handler.removeCallbacks(this)
            runCatching { service.removeUpdates(this) }
            if (location == null) promise.reject("ERR_LOCATION", "Location unavailable", null)
            else promise.resolve(mapOf("latitude" to location.latitude, "longitude" to location.longitude))
          }
        }
        try {
          val precise = ctx.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
          val provider = when {
            service.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            precise && service.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            else -> null
          }
          if (provider == null) listener.run() else {
            handler.postDelayed(listener, 20000L)
            @Suppress("DEPRECATION", "MissingPermission")
            service.requestSingleUpdate(provider, listener, Looper.getMainLooper())
          }
        } catch (_: RuntimeException) { listener.run() }
      }
      Unit
    }
    AsyncFunction("periodic") { user: String -> TwineCheckJob.enabled(ctx, user) }
    AsyncFunction("startChecks") { user: String, base: String, key: String ->
      allowed() && TwineCheckJob.start(ctx, user, base, key)
    }
    AsyncFunction("stopChecks") { TwineCheckJob.stop(ctx) }
    OnActivityEntersForeground { TwineCheckJob.active = true }
    OnActivityEntersBackground { TwineCheckJob.active = false }
    AsyncFunction("enabled") { user: String -> prefs.getBoolean(user, false) && allowed() }
    AsyncFunction("enable") { user: String, value: Boolean ->
      val enabled = value && allowed()
      prefs.edit().putBoolean(user, enabled).apply()
      if (!enabled) manager.cancel("twine-live", 1)
      enabled
    }
    AsyncFunction("message") { user: String, count: Int ->
      if (prefs.getBoolean(user, false)) post(false, count)
    }
    AsyncFunction("clear") { manager.cancel("twine-live", 1) }
    AsyncFunction("test") {
      if (!allowed()) return@AsyncFunction false
      handler.postDelayed({ runCatching { post(true, 1) } }, 10000L)
      true
    }
    OnDestroy { handler.removeCallbacksAndMessages(null) }
  }
}
