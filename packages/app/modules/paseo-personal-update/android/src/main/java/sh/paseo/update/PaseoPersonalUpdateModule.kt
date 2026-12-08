package sh.paseo.update

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.MessageDigest

class PaseoPersonalUpdateModule : Module() {
  @Suppress("DEPRECATION")
  override fun definition() = ModuleDefinition {
    Name("PaseoPersonalUpdate")

    AsyncFunction("verify") { sha256: String, versionCode: Int ->
      val context = checkNotNull(appContext.reactContext)
      val apk = File(context.cacheDir, "paseo-personal-update.apk")
      val digest = MessageDigest.getInstance("SHA-256")
      apk.inputStream().buffered().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          digest.update(buffer, 0, count)
        }
      }
      check(digest.digest().joinToString("") { "%02x".format(it) } == sha256) {
        "APK checksum does not match the published release"
      }
      val packages = context.packageManager
      val installed = packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
      val update = checkNotNull(packages.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES))
      check(update.packageName == installed.packageName &&
        update.longVersionCode == versionCode.toLong() &&
        update.longVersionCode > installed.longVersionCode) {
        "APK is not a newer build of the installed app"
      }
      val signer = checkNotNull(installed.signingInfo).apkContentsSigners.toSet()
      check(signer.isNotEmpty() && signer == checkNotNull(update.signingInfo).apkContentsSigners.toSet()) {
        "APK signing certificate does not match the installed app"
      }
    }

    AsyncFunction("install") {
      val activity = checkNotNull(appContext.currentActivity)
      if (!activity.packageManager.canRequestPackageInstalls()) {
        activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
        return@AsyncFunction false
      }
      val apk = File(activity.cacheDir, "paseo-personal-update.apk")
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.FileSystemFileProvider", apk)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      activity.startActivity(intent)
      true
    }.runOnQueue(Queues.MAIN)
  }
}
