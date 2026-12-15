package app.twine.alerts

import android.app.job.*
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject
import kotlin.concurrent.thread

class TwineCheckJob : JobService() {
  companion object {
    private const val ID = 14607
    @Volatile var active = false
    private fun scheduler(c: Context) = c.getSystemService(JobScheduler::class.java)
    private fun file(c: Context) = File(c.noBackupFilesDir, "twine-periodic.json")
    private fun receipt(c: Context) = File(c.noBackupFilesDir, "twine-periodic-ack")
    private fun config(c: Context) = runCatching { JSONObject(file(c).readText()) }.getOrNull()
    @Synchronized fun enabled(c: Context, user: String) =
      config(c)?.optString("user") == user && scheduler(c).getPendingJob(ID) != null
    @Synchronized fun stop(c: Context) {
      scheduler(c).cancel(ID)
      file(c).delete()
      receipt(c).delete()
    }
    @Synchronized fun start(c: Context, user: String, base: String, key: String): Boolean {
      val url = URL(base.trimEnd('/') + "/push/periodic/check")
      require(url.protocol == "https" || (url.protocol == "http" && url.host in listOf("127.0.0.1", "localhost")))
      require(key.matches(Regex("[a-f0-9]{64}")))
      stop(c)
      file(c).writeText(JSONObject().put("user", user).put("url", url.toString()).put("key", key).toString())
      val job = JobInfo.Builder(ID, ComponentName(c, TwineCheckJob::class.java))
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(900000L).build()
      if (scheduler(c).schedule(job) == JobScheduler.RESULT_SUCCESS) return true
      stop(c)
      return false
    }
  }

  private var running: JobParameters? = null
  override fun onStopJob(params: JobParameters): Boolean {
    running = null
    return false
  }
  override fun onStartJob(params: JobParameters): Boolean {
    val cfg = config(this) ?: return false
    if (active || !Alerts(this).allowed()) return false
    running = params
    thread {
      val result = runCatching {
        val conn = URL(cfg.getString("url")).openConnection() as HttpURLConnection
        try {
          conn.instanceFollowRedirects = false
          conn.connectTimeout = 6000
          conn.readTimeout = 6000
          conn.requestMethod = "POST"
          conn.setRequestProperty("Content-Type", "application/json")
          conn.doOutput = true
          val ack = runCatching { receipt(this).readText() }.getOrDefault("")
          val request = JSONObject().put("key", cfg.getString("key")).put("ack", ack)
          conn.outputStream.use { it.write(request.toString().toByteArray()) }
          when (conn.responseCode) {
            401 -> JSONObject().put("revoked", true)
            200 -> JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            else -> null
          }
        } finally { conn.disconnect() }
      }.getOrNull()
      Handler(Looper.getMainLooper()).post {
        if (running === params) {
          running = null
          synchronized(TwineCheckJob.Companion) {
            if (config(this)?.optString("key") == cfg.getString("key")) {
              if (result?.optBoolean("revoked") == true) stop(this)
              val count = result?.optInt("count") ?: 0
              if (count > 0 && !active) runCatching {
                if (Alerts(this).post(false, count)) {
                  val token = result?.optString("receipt").orEmpty()
                  if (token.matches(Regex("[a-f0-9]{32}"))) receipt(this).writeText(token)
                }
              }
            }
          }
          jobFinished(params, false)
        }
      }
    }
    return true
  }
}
