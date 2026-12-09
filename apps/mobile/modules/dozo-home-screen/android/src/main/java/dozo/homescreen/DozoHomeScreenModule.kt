package dozo.homescreen

import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Only the launcher shortcuts: a tap opens the app at the item's link, so no JS is involved. */
class DozoHomeScreenModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DozoHomeScreen")

    Function("setShortcutItems") { items: List<Map<String, Any?>> ->
      val context = appContext.reactContext ?: return@Function
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N_MR1) return@Function
      val shortcuts = items.mapNotNull { item ->
        val id = item["id"] as? String ?: return@mapNotNull null
        val title = item["title"] as? String ?: return@mapNotNull null
        val url = item["url"] as? String ?: return@mapNotNull null
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(context.packageName)
        ShortcutInfo.Builder(context, id)
          .setShortLabel(title)
          .apply { (item["subtitle"] as? String)?.let { setLongLabel(it) } }
          .setIntent(intent)
          .build()
      }
      context.getSystemService(ShortcutManager::class.java)?.setDynamicShortcuts(shortcuts)
    }
  }
}
