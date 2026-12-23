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
import java.util.UUID

class PaseoPersonalUpdateModule : Module() {
  @Suppress("DEPRECATION")
  override fun definition() = ModuleDefinition {
    Name("PaseoPersonalUpdate")

    AsyncFunction("verifyAndInstall") { apkPath: String, sha256: String, versionCode: Int ->
      val activity = checkNotNull(appContext.currentActivity)
      val context = checkNotNull(appContext.reactContext)
      // Ask for install permission before consuming the downloaded file so a
      // denied permission leaves the unique cache file available for retry.
      if (!activity.packageManager.canRequestPackageInstalls()) {
        activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
        return@AsyncFunction false
      }
      check(sha256.matches(Regex("^[a-f0-9]{64}$"))) { "Invalid APK checksum" }

      val source = resolveUpdateFile(context.cacheDir, apkPath)
      check(source.isFile) { "Downloaded APK is missing" }
      val verifiedDir = File(context.cacheDir, "paseo-update-verified").apply { mkdirs() }
      val staleCutoff = System.currentTimeMillis() - 10 * 60 * 1000L
      verifiedDir.listFiles()
        ?.filter { it.isFile && it.lastModified() < staleCutoff }
        ?.forEach { it.delete() }

      // Copy the downloaded APK into a private, native-owned file while hashing.
      // Everything after this point validates and installs only this copy, so
      // the path handed to the installer cannot be swapped by the JS layer.
      val verified = File(verifiedDir, "paseo-personal-update-${UUID.randomUUID()}.apk")
      try {
        val digest = MessageDigest.getInstance("SHA-256")
        source.inputStream().use { input ->
          verified.outputStream().use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              val count = input.read(buffer)
              if (count < 0) break
              digest.update(buffer, 0, count)
              output.write(buffer, 0, count)
            }
          }
        }
        check(digest.digest().joinToString("") { "%02x".format(it) } == sha256) {
          "APK checksum does not match the published release"
        }

        val packages = context.packageManager
        val installed = packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        val update = checkNotNull(
          packages.getPackageArchiveInfo(verified.path, PackageManager.GET_SIGNING_CERTIFICATES)
        ) { "Unable to read the APK manifest" }
        check(update.packageName == installed.packageName &&
          update.longVersionCode == versionCode.toLong() &&
          update.longVersionCode > installed.longVersionCode) {
          "APK is not a newer build of the installed app"
        }
        val signer = checkNotNull(installed.signingInfo).apkContentsSigners.toSet()
        check(signer.isNotEmpty() && signer == checkNotNull(update.signingInfo).apkContentsSigners.toSet()) {
          "APK signing certificate does not match the installed app"
        }

        // The download cache copy is no longer needed once the verified copy exists.
        source.delete()

        val uri = FileProvider.getUriForFile(
          activity,
          "${activity.packageName}.FileSystemFileProvider",
          verified
        )
        val intent = Intent(Intent.ACTION_VIEW)
          .setDataAndType(uri, "application/vnd.android.package-archive")
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.startActivity(intent)
        true
      } catch (error: Throwable) {
        verified.delete()
        source.delete()
        throw error
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun resolveUpdateFile(cacheDir: File, apkPath: String): File {
    val rawPath = if (apkPath.startsWith("file://")) Uri.parse(apkPath).path else apkPath
    checkNotNull(rawPath) { "Invalid APK path" }
    val canonical = File(rawPath).canonicalFile
    val cacheRoot = cacheDir.canonicalFile
    check(canonical.path.startsWith(cacheRoot.path + File.separator)) {
      "APK must be inside the update cache"
    }
    return canonical
  }
}
