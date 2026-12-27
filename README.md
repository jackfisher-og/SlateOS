# Google Dock Theme

A GNOME Shell extension (GNOME 45–51) that transforms the desktop with an always-visible full-width `#1a1a1a` bottom dock, circular app badges, a Google-inspired floating Apps Panel, cohesive `#1a1a1a` shell & system window theming, and optional USB Android phone mirroring via `scrcpy`.

## Features

- **Always-Visible Full-Width Bottom Dock**: Anchored flush to the bottom edge of the primary monitor with `10px` top corners, `0px` bottom corners, and `#1a1a1a` background with configurable transparency.
- **Circular App Badges & Native Circle Detection**: Wraps `28px` icons in solid `#ffffff` circles (`5px` padding → `38px` total), while automatically detecting natively circular icons (e.g. Chrome, Spotify, Netflix, Discord) and rendering them at `38px` without a white ring.
- **Custom Open & Focused Indicators**: Replaces GNOME's default dot with a subtle `2px` grey dot when an app is open and a `2px` rounded grey bar (`75%` icon width) when focused.
- **Slate Google Launcher Pill & Floating Apps Panel**: Left-side slate pill button (`google-white-icon.svg`) and single-tap **Super** open a centered `#1a1a1a` searchable 6-column alphabetical Apps Panel styled with bundled **Google Sans** (also applied to dock hover tooltips). Double-tap **Super** opens GNOME's `#1a1a1a` Workspaces View (with GNOME's built-in App Grid disabled while active).
- **Top Bar & Shell Styling**: Transparent top bar that transitions to `#1a1a1a` when a window is maximized, left-aligned Date/Time button, `#1a1a1a` Control Centre and Date/Time popovers, and optional dark `#1a1a1a` GTK4/Libadwaita/GTK3 system window theme override.
- **Phone Screen Mirroring Button (Optional)**: When `scrcpy` is installed and an Android phone is connected via ADB, a matching slate circular phone button automatically appears next to the **G** pill button to launch or focus `scrcpy`.
- **Extensions Manager Settings**:
  - **Dock Layout** selector (**Full** screen-width bottom bar or **Floating** pill `10px` above the bottom edge)
  - **Dock Transparency** slider (`0%` solid `#1a1a1a` to `100%` fully transparent)
  - **Icon Gap** slider (`0 px` to `48 px` spacing between icons)
  - **Force `#1a1a1a` Dark Window Theme** toggle

## Installation

1. Symlink or copy this folder into your GNOME Shell extensions directory using the extension UUID (`google-dock-theme@local`):

   ```bash
   ln -s /home/jackfisher/GoogleDockTheme ~/.local/share/gnome-shell/extensions/google-dock-theme@local
   ```

2. If you edit the schema XML, recompile it:

   ```bash
   glib-compile-schemas /home/jackfisher/GoogleDockTheme/schemas/
   ```

3. Log out and log back in, then enable **Google Dock Theme** in **Extensions Manager** (or run `gnome-extensions enable google-dock-theme@local`).

## Optional: Phone Screen Mirroring (`scrcpy`)

The dock's phone mirroring button only appears when **`scrcpy`** (and **`adb`**) are installed and an Android device is connected.

### Install `scrcpy`

- **Fedora**:
  ```bash
  sudo dnf copr enable zeno/scrcpy
  sudo dnf install scrcpy
  ```
- **Ubuntu / Debian**:
  ```bash
  sudo apt install scrcpy
  ```
- **Arch Linux**:
  ```bash
  sudo pacman -S scrcpy
  ```

### Enable USB Debugging on Your Android Phone

1. Open **Settings → About Phone** and tap **Build Number** 7 times to unlock **Developer Options**.
2. Go to **Settings → System → Developer Options** and enable **USB Debugging**.
3. Plug your phone into your PC with a USB cable and tap **Allow** on the USB Debugging prompt on your phone.
4. A slate circular phone icon will automatically appear to the right of the **G** button in the dock—click it to launch (or focus) `scrcpy`.
