package mx.edu.uteq.hermes.wear.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material.Text

object HermesColors {
    val Background = Color(0xFF0F172A)
    val Surface = Color(0xFF1E2937)
    val Sos = Color(0xFFDC2626)
    val Alert = Color(0xFFEF4444)
    val Blue = Color(0xFF3B82F6)
    val BlueDark = Color(0xFF1D4ED8)
    val Success = Color(0xFF10B981)
    val Warning = Color(0xFFF59E0B)
    val TextSecondary = Color(0xFF9CA3AF)
    val TextPrimary = Color(0xFFF9FAFB)
}

@Composable
fun ScreenBox(modifier: Modifier = Modifier, background: Color = HermesColors.Background, content: @Composable () -> Unit) {
    Box(
        modifier = modifier.fillMaxSize().background(background),
        contentAlignment = Alignment.Center,
    ) { content() }
}

@Composable
fun CenteredColumn(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Column(
        modifier = modifier.fillMaxSize().padding(horizontal = 26.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) { content() }
}

@Composable
fun Body(text: String, color: Color = HermesColors.TextSecondary, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = color,
        fontSize = 11.sp,
        lineHeight = 14.sp,
        textAlign = TextAlign.Center,
        modifier = modifier,
    )
}

@Composable
fun Title(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = HermesColors.TextPrimary,
        fontSize = 15.sp,
        fontWeight = FontWeight.Bold,
        textAlign = TextAlign.Center,
        modifier = modifier,
    )
}

/** Anillo que recorre el borde de la pantalla redonda. */
@Composable
fun EdgeRing(progress: Float, color: Color, strokeWidth: Dp = 7.dp, track: Color = Color(0x33FFFFFF)) {
    Canvas(modifier = Modifier.fillMaxSize().padding(2.dp)) {
        val stroke = Stroke(width = strokeWidth.toPx(), cap = StrokeCap.Round)
        val inset = strokeWidth.toPx() / 2
        val arcSize = Size(size.width - inset * 2, size.height - inset * 2)
        drawArc(track, 0f, 360f, false, Offset(inset, inset), arcSize, style = stroke)
        drawArc(color, -90f, 360f * progress.coerceIn(0f, 1f), false, Offset(inset, inset), arcSize, style = stroke)
    }
}

@Composable
fun SosCircle(
    modifier: Modifier = Modifier,
    size: Dp = 104.dp,
    color: Color = HermesColors.Sos,
    label: String = "SOS",
    caption: String? = null,
    captionColor: Color = Color(0xFFFFE4E6),
) {
    Box(
        modifier = modifier.size(size).clip(CircleShape).background(color),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(label, color = Color.White, fontSize = 26.sp, fontWeight = FontWeight.ExtraBold)
            if (caption != null) Text(caption, color = captionColor, fontSize = 11.sp)
        }
    }
}

@Composable
fun ActionButton(text: String, onClick: () -> Unit, color: Color = HermesColors.Blue, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .padding(top = 8.dp)
            .heightIn(min = 34.dp)
            .clip(RoundedCornerShape(50))
            .background(color)
            .clickable(onClick = onClick)
            .padding(horizontal = 22.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}