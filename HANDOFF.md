# Router-Home v3.2.7 web · Android 1.3 (versionCode 13)

## 16 December 2026

Dashboard rates clear on missing data, counter reset or uplink switch. Stale interface replies are ignored. Chart styling and the Android router list adapt to narrow screens. Android companion 1.3 code 13. Deploy the web package separately.

Interface reference was UniFi Network. The changes use the existing app's own components.

Changed files

- `home-ui/Makefile`
- `home-ui/files/usr/share/home-ui/version`
- `home-ui/files/www/home/sw.js`
- `home-ui/files/www/home/app.css`
- `home-ui/files/www/home/home.js`
- `home-ui/files/www/home/index.html`
- `android/app/build.gradle`
- `android/app/src/main/assets/routers.html`

### Check on device

Use the mock router to switch uplinks. Check for stale rates and verify the Android router list with long names.

Source review only for native screens. Android builds and hardware testing are pending. Each future change should update this handoff with touched files, checks and remaining issues.

### Termux retry

This revision uses a temporary GitHub clone and preserves existing repository notes below. Earlier push instructions are historical. Keep this file up to date with each future change.

```bash
d=$(mktemp -d) &&
unzip -q "$HOME/storage/downloads/AllApps-Retry.zip" -d "$d" &&
bash "$d/AllApps-Retry/push.sh" push Router-Home
```

<!-- AllApps-20261216-Router-Home-3.2.7 -->
