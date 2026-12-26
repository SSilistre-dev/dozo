package dozo.systembars

import android.os.Build
import android.view.View
import android.view.WindowInsetsController
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The navigation bar's light or dark look. React Native sets it once, from the system's mode when
 * the window opens, and the system draws its button bar's backdrop from it; the app's own Light or
 * Dark choice sets it from then on, as it sets the status bar.
 */
class DozoSystemBarsModule : Module() {
  // Before Android 11 the light bar is a deprecated view flag, the only way there is.
  @Suppress("DEPRECATION")
  override fun definition() = ModuleDefinition {
    Name("DozoSystemBars")

    AsyncFunction("setNavigationBarLight") { light: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val flag = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (light) flag else 0, flag)
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val view = window.decorView
        val flag = View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        view.systemUiVisibility = if (light) view.systemUiVisibility or flag else view.systemUiVisibility and flag.inv()
      }
    }.runOnQueue(Queues.MAIN)
  }
}
