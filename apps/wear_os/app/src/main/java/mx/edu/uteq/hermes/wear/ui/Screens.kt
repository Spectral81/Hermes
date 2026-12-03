package mx.edu.uteq.hermes.wear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material.CircularProgressIndicator
import androidx.wear.compose.material.Text
import mx.edu.uteq.hermes.wear.Screen
import mx.edu.uteq.hermes.wear.UiState
import mx.edu.uteq.hermes.wear.WatchViewModel

@Composable
fun HermesWatchApp(ui: UiState, vm: WatchViewModel, onRequestLocation: () -> Unit) {
    when (val screen = ui.screen) {
        Screen.Boot -> ScreenBox { Body("Cargando…") }
        is Screen.Pairing -> PairingScreen(screen)
        Screen.Unlinked -> UnlinkedScreen(onLink = vm::startPairing)
        Screen.Main -> if (ui.cooldownSeconds > 0) CooldownScreen(ui) else MainScreen(ui, vm)
        is Screen.Holding -> HoldingScreen(screen.progress, onRelease = vm::holdRelease)
        is Screen.Countdown -> CountdownScreen(screen.seconds, onCancel = vm::cancelCountdown)
        Screen.Sending -> SendingScreen()
        is Screen.Sent -> SentScreen(screen.time)
        is Screen.SendError -> ErrorScreen(screen.message, onRetry = vm::sendSos, onDismiss = vm::dismissError)
        Screen.Options -> OptionsScreen(ui.displayName, onUnlink = vm::askUnlink, onBack = vm::backToMain)
        Screen.ConfirmUnlink -> ConfirmUnlinkScreen(onConfirm = vm::confirmUnlink, onCancel = vm::backToMain)
        Screen.LocationPrompt -> LocationPromptScreen(
            onAllow = onRequestLocation,
            onSkip = vm::locationDecided,
        )
    }
}

@Composable
private fun StatusRow(ui: UiState) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(ui.clock, color = HermesColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val dot = if (ui.online) HermesColors.Success else HermesColors.Warning
            Box(Modifier.size(6.dp).clip(CircleShape).background(dot))
            Text(
                if (ui.online) "Conectado" else "Sin conexión",
                color = HermesColors.TextSecondary,
                fontSize = 11.sp,
            )
            if (ui.battery >= 0) {
                Text(
                    "${ui.battery}%",
                    color = if (ui.lowBattery) HermesColors.Warning else HermesColors.TextSecondary,
                    fontSize = 11.sp,
                )
            }
        }
    }
}

@Composable
private fun MainScreen(ui: UiState, vm: WatchViewModel) {
    ScreenBox {
        Column(
            modifier = Modifier.fillMaxSize().padding(top = 18.dp, bottom = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                StatusRow(ui)
                if (!ui.online) {
                    Spacer(Modifier.size(3.dp))
                    Text(
                        "La alerta podría no enviarse",
                        color = Color(0xFF1F1300),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(HermesColors.Warning)
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }

            Box(
                modifier = Modifier.pointerInput(Unit) {
                    detectTapGestures(onPress = {
                        vm.holdStart()
                        tryAwaitRelease()
                        vm.holdRelease()
                    })
                },
            ) { SosCircle(caption = "Mantén presionado") }

            if (ui.lowBattery) {
                Text("Batería baja · carga tu reloj", color = HermesColors.Warning, fontSize = 11.sp)
            } else {
                Text(
                    "${ui.displayName} · Vinculado",
                    color = HermesColors.TextSecondary,
                    fontSize = 11.sp,
                    modifier = Modifier.clickable { vm.openOptions() }.padding(horizontal = 12.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@Composable
private fun HoldingScreen(progress: Float, onRelease: () -> Unit) {
    ScreenBox {
        EdgeRing(progress = progress, color = HermesColors.Alert, strokeWidth = 9.dp)
        Box(
            modifier = Modifier.pointerInput(Unit) {
                detectTapGestures(onPress = {
                    tryAwaitRelease()
                    onRelease()
                })
            },
        ) { SosCircle(caption = "Sigue presionando…") }
    }
}

@Composable
private fun CountdownScreen(seconds: Int, onCancel: () -> Unit) {
    ScreenBox {
        EdgeRing(progress = seconds / 3f, color = HermesColors.Alert, strokeWidth = 9.dp)
        CenteredColumn {
            Body("Enviando SOS en", HermesColors.TextPrimary)
            Text(
                "$seconds",
                color = HermesColors.TextPrimary,
                fontSize = 44.sp,
                fontWeight = FontWeight.ExtraBold,
            )
            ActionButton("Cancelar", onClick = onCancel, color = HermesColors.Surface)
        }
    }
}

@Composable
private fun SendingScreen() {
    ScreenBox {
        CenteredColumn {
            CircularProgressIndicator(
                modifier = Modifier.size(38.dp),
                indicatorColor = HermesColors.Alert,
                trackColor = HermesColors.Surface,
            )
            Spacer(Modifier.size(8.dp))
            Title("Enviando alerta…")
            Body("Obteniendo ubicación")
        }
    }
}

@Composable
private fun SentScreen(time: String) {
    ScreenBox(
        background = HermesColors.Background,
    ) {
        Box(
            Modifier.fillMaxSize().background(
                Brush.radialGradient(listOf(Color(0xFF065F46), HermesColors.Background)),
            ),
        )
        CenteredColumn {
            Box(
                Modifier.size(44.dp).clip(CircleShape).background(HermesColors.Success),
                contentAlignment = Alignment.Center,
            ) { Text("✓", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold) }
            Spacer(Modifier.size(6.dp))
            Title("SOS enviado")
            Body("El personal fue notificado. Mantén la calma, la ayuda va en camino.", HermesColors.TextPrimary)
            Body(time)
        }
    }
}

@Composable
private fun ErrorScreen(message: String, onRetry: () -> Unit, onDismiss: () -> Unit) {
    ScreenBox {
        CenteredColumn {
            Box(
                Modifier.size(34.dp).clip(CircleShape).background(HermesColors.Sos),
                contentAlignment = Alignment.Center,
            ) { Text("!", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold) }
            Spacer(Modifier.size(4.dp))
            Title("No se pudo enviar")
            Body(message)
            ActionButton("Reintentar", onClick = onRetry, color = HermesColors.Sos)
            Text(
                "Cerrar",
                color = HermesColors.TextSecondary,
                fontSize = 11.sp,
                modifier = Modifier.clickable(onClick = onDismiss).padding(6.dp),
            )
        }
    }
}

@Composable
private fun CooldownScreen(ui: UiState) {
    ScreenBox {
        EdgeRing(progress = ui.cooldownSeconds / 30f, color = HermesColors.Warning, strokeWidth = 8.dp)
        CenteredColumn {
            SosCircle(size = 80.dp, color = HermesColors.Surface, label = "SOS", caption = "Enviado", captionColor = HermesColors.TextSecondary)
            Spacer(Modifier.size(8.dp))
            Body("Podrás enviar otro SOS en ${ui.cooldownSeconds} s", HermesColors.Warning)
        }
    }
}

@Composable
private fun PairingScreen(screen: Screen.Pairing) {
    ScreenBox {
        CenteredColumn {
            Box(
                Modifier.size(28.dp).clip(CircleShape).background(HermesColors.Surface),
                contentAlignment = Alignment.Center,
            ) { Text("⌚", fontSize = 15.sp) }
            Spacer(Modifier.size(2.dp))
            Title("Reloj no vinculado")
            if (screen.code != null) {
                Body("En tu teléfono abre HERMES › Perfil › Vincular reloj e ingresa:")
                Spacer(Modifier.size(4.dp))
                Text(
                    screen.code,
                    color = HermesColors.TextPrimary,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .border(1.dp, HermesColors.Blue, RoundedCornerShape(8.dp))
                        .background(Color(0x221D4ED8), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                )
                Body("Caduca en %d:%02d".format(screen.secondsLeft / 60, screen.secondsLeft % 60))
            } else {
                Body(screen.notice ?: "Generando código…", if (screen.notice != null) HermesColors.Warning else HermesColors.TextSecondary)
            }
        }
    }
}

@Composable
private fun UnlinkedScreen(onLink: () -> Unit) {
    ScreenBox {
        CenteredColumn {
            Box(
                Modifier.size(34.dp).clip(CircleShape).background(HermesColors.Surface),
                contentAlignment = Alignment.Center,
            ) { Text("🔒", fontSize = 18.sp) }
            Spacer(Modifier.size(4.dp))
            Title("Reloj desvinculado")
            Body("Este reloj ya no está ligado a tu cuenta. Vincúlalo de nuevo desde tu teléfono.")
            ActionButton("Vincular", onClick = onLink)
        }
    }
}

@Composable
private fun OptionsScreen(name: String, onUnlink: () -> Unit, onBack: () -> Unit) {
    ScreenBox {
        CenteredColumn {
            Title("Opciones")
            Body(name)
            ActionButton("Desvincular reloj", onClick = onUnlink, color = HermesColors.Sos)
            ActionButton("Volver", onClick = onBack, color = HermesColors.Surface)
        }
    }
}

@Composable
private fun ConfirmUnlinkScreen(onConfirm: () -> Unit, onCancel: () -> Unit) {
    ScreenBox {
        CenteredColumn {
            Title("¿Desvincular?")
            Body("Se borrarán los datos de este reloj y dejará de enviar SOS.")
            ActionButton("Desvincular", onClick = onConfirm, color = HermesColors.Sos)
            ActionButton("Cancelar", onClick = onCancel, color = HermesColors.Surface)
        }
    }
}

@Composable
private fun LocationPromptScreen(onAllow: () -> Unit, onSkip: () -> Unit) {
    ScreenBox {
        CenteredColumn {
            Title("Ubicación")
            Body("Permite el acceso para enviar tu posición exacta con el SOS. Sin ella se usa el campus.")
            ActionButton("Permitir", onClick = onAllow)
            Text(
                "Ahora no",
                color = HermesColors.TextSecondary,
                fontSize = 11.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier.clickable(onClick = onSkip).padding(6.dp),
            )
        }
    }
}
