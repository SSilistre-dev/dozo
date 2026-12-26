package dozo.systembars

import androidx.core.view.WindowInsetsControllerCompat
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The system bars' light or dark look. React Native sets the navigation bar's once, from the
 * system's mode when the window opens, and the system draws the button bar's backdrop from it; the
 * app's own Light or Dark choice sets both bars from then on. The status bar is set with it: once
 * the window's look is set here, Android stops reading the status bar's from the older flags.
 */
class DozoSystemBarsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DozoSystemBars")

    AsyncFunction("setSystemBarsLight") { light: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      WindowInsetsControllerCompat(window, window.decorView).run {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
      }
    }.runOnQueue(Queues.MAIN)
  }
}
