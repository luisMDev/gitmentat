# Brand assets

| File | Use |
| --- | --- |
| `logo-white.svg` | The GitMentat mark, white on transparent. Default everywhere (dark UI). |
| `logo-black.svg` | The same mark, black on transparent, for light backgrounds. |
| `app-icon.svg` / `app-icon.png` | White mark on a `#0B1014` rounded square (1024 px). Source of the Tauri icon set. |
| `banner.svg` / `banner.png` | README banner, 1280x320 (PNG exported at 2x). The wordmark is Inter SemiBold converted to outlines, so it needs no font. |

The mark lives in a square `0 0 1000 1000` viewBox. The in-app logo
(`src/web/components/Logo.tsx`) and the favicon (`public/favicon.svg`) inline the
same path.

To regenerate the Tauri icons after changing `app-icon.png`:

```sh
bunx tauri icon assets/brand/app-icon.png -o src-tauri/icons
```

Then delete the generated `android/`, `ios/`, `Square*Logo.png`, `StoreLogo.png`
and `64x64.png`: the app only ships desktop bundles.
