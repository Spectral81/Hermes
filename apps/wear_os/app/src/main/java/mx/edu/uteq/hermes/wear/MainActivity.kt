package mx.edu.uteq.hermes.wear

import android.Manifest
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.wear.compose.material.MaterialTheme
import mx.edu.uteq.hermes.wear.ui.HermesWatchApp

class MainActivity : ComponentActivity() {
    private val viewModel: WatchViewModel by viewModels()

    private val locationPermission = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { viewModel.locationDecided() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            val ui by viewModel.state.collectAsState()
            val keepOn = ui.screen is Screen.Holding || ui.screen is Screen.Countdown || ui.screen is Screen.Sending
            if (keepOn) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

            BackHandler(enabled = ui.screen is Screen.Options || ui.screen is Screen.ConfirmUnlink) {
                viewModel.backToMain()
            }
            BackHandler(enabled = ui.screen is Screen.Countdown) { viewModel.cancelCountdown() }

            MaterialTheme {
                HermesWatchApp(
                    ui = ui,
                    vm = viewModel,
                    onRequestLocation = {
                        locationPermission.launch(
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            ),
                        )
                    },
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        viewModel.onForeground()
    }
}
