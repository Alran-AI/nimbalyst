package com.alran.app.ui.theme

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver

/**
 * Material roles mapped onto [AlranColors] so screens that read
 * `MaterialTheme.colorScheme` pick up the Alran palette. Screens sit on
 * `backgroundSecondary` (1A1A1A); cards and grouped rows step up through the
 * surface containers, like iOS's inset-grouped lists.
 */
internal val AlranColorScheme = darkColorScheme(
    primary = AlranColors.primary,
    onPrimary = Color.White,
    primaryContainer = AlranColors.primary.copy(alpha = 0.18f).compositeOver(AlranColors.background),
    onPrimaryContainer = AlranColors.primary,
    inversePrimary = AlranColors.primary,
    secondary = AlranColors.textMuted,
    onSecondary = AlranColors.backgroundSecondary,
    secondaryContainer = AlranColors.backgroundTertiary,
    onSecondaryContainer = AlranColors.text,
    tertiary = AlranColors.purple,
    onTertiary = AlranColors.backgroundSecondary,
    tertiaryContainer = AlranColors.purple.copy(alpha = 0.18f).compositeOver(AlranColors.background),
    onTertiaryContainer = AlranColors.purple,
    background = AlranColors.backgroundSecondary,
    onBackground = AlranColors.text,
    surface = AlranColors.backgroundSecondary,
    onSurface = AlranColors.text,
    surfaceVariant = AlranColors.backgroundTertiary,
    onSurfaceVariant = AlranColors.textMuted,
    surfaceTint = Color.Transparent,
    inverseSurface = AlranColors.text,
    inverseOnSurface = AlranColors.backgroundSecondary,
    error = AlranColors.error,
    onError = Color.White,
    errorContainer = AlranColors.error.copy(alpha = 0.15f).compositeOver(AlranColors.background),
    onErrorContainer = AlranColors.error,
    outline = AlranColors.border,
    outlineVariant = AlranColors.backgroundTertiary,
    scrim = Color.Black,
    surfaceBright = AlranColors.backgroundActive,
    surfaceDim = AlranColors.backgroundSecondary,
    surfaceContainerLowest = AlranColors.backgroundSecondary,
    surfaceContainerLow = AlranColors.background,
    surfaceContainer = AlranColors.background,
    surfaceContainerHigh = AlranColors.backgroundTertiary,
    surfaceContainerHighest = AlranColors.backgroundActive
)

@Composable
fun AlranAndroidTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = AlranColorScheme,
        typography = AlranTypography,
        shapes = AlranMaterialShapes
    ) {
        // Dark-only, like iOS. The XML theme paints the same window background,
        // so there is no light flash before the first frame.
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = MaterialTheme.colorScheme.background,
            content = content
        )
    }
}
