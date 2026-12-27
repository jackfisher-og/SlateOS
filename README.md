# Google Dock Theme

**Google Dock Theme** is a GNOME Shell extension (compatible with **GNOME 45–51**) designed to give your Linux desktop a cohesive, Dark Google / Material 3 Expressive aesthetic and workflow.

Rather than changing just the dock, it unifies the entire desktop experience around a deep `#1a1a1a` palette, soft lavender (`#c8cdfa`) accents, system-wide **Google Sans** typography, an always-visible dock, a dedicated launcher and set of quick-access utility panels (file search, system capacity monitor, task manager), and a matching lock screen.

---

## Global Hotkeys

| Hotkey | Action |
| :--- | :--- |
| **`Super`** *(single tap)* | Toggle the floating **Apps Panel** (or close any currently open Google Dock Theme panel / Workspaces View). |
| **`Super` × 2** *(double tap)* | Open GNOME's `#1a1a1a` **Workspaces View**. |
| **`Super + C`** | Toggle the centered **System Capacity** panel (**CPU**, **RAM**, **SSD**, and **GPU** used, maximum, and `%`). |
| **`Super + Alt + Space`** | Toggle the centered **File Search** panel to search files and folders on your system. |
| **`Super + T`** | Toggle the centered **Task Manager** panel listing all running foreground and background tasks. |
| **`Escape`** | Clear the active search/filter input, or close the currently open panel. |

---

## Features

### Dock & App Icons
- **Always-Visible Bottom Dock**: Keeps the dock permanently visible without needing to open the Overview, hiding GNOME's default overview dash.
- **Full & Floating Layouts**: Switch live between **Full** (spans the full width of the screen, flush with the bottom edge, `10px` top corners) and **Floating** (centered pill shape sitting `10px` above the bottom edge).
- **Circular App Badges & Native Circle Detection**: Renders `28px` app icons inside solid `#ffffff` circles (`5px` padding → `38px` total), while automatically detecting natively circular icons (such as Chrome, Spotify, Netflix, and Discord) and displaying them at `38px` without an extra white ring.
- **Custom Open & Focused Indicators**: Replaces GNOME's stock running dot with a subtle `2px` grey dot for open apps and a `2px` rounded grey bar (`75%` icon width) for the focused app, tucked cleanly beneath the icon without increasing dock height.
- **Interactive Hover, Click & Drag-and-Drop**: Smoothly dims the icon badge on hover, applies a shrink-and-spring-back animation on click, and smoothly slides neighboring icons out of the way when rearranging pinned apps via drag-and-drop.
- **Slate Google Launcher Pill**: Places a custom slate pill button (`google-white-icon.svg`) on the left side of the dock separated by padded `2px` dividers.

### Apps Panel & Workspaces
- **Floating Alphabetical Apps Panel**: Clicking the **G** pill or tapping **Super** opens a centered `#1a1a1a` 6-column searchable grid of installed applications styled with **Google Sans**.
- **Native Right-Click App Menus**: Right-clicking any app tile in the Apps Panel opens GNOME's native application context menu (pin/unpin, new window, app details, etc.).
- **Dedicated Workspaces View**: Double-tapping **Super** opens GNOME's Workspaces View against a matching `#1a1a1a` background, while GNOME's built-in App Grid is disabled while the extension is active.

### Quick-Access Utility Panels
- **System Capacity Monitor (`Super + C`)**: Displays a 2×2 dashboard of **CPU**, **RAM**, **SSD**, and **GPU** (NVIDIA, AMD, and Intel telemetry) showing live **Used**, **Maximum**, and **Percentage** capacity with color-coded progress bars. Only polls while open.
- **System File Search (`Super + Alt + Space`)**: Spotlight-style centered search bar that searches files and folders across your home directory asynchronously (excluding `.desktop` app launchers and noisy cache/build directories). Supports `Up`/`Down` navigation, `Enter` to open, and `Shift + Enter` (or the folder button) to reveal in Files.
- **Task Manager (`Super + T`)**: Lists all running **Foreground** (windowed apps with icons) and **Background** processes with live CPU % and RAM usage, search filtering, `All` / `Foreground` / `Background` tabs, and **`End`** (`SIGTERM`) / **`Force`** (`SIGKILL` or `Shift + Click`) termination controls (protecting PID 1 and `gnome-shell`).

### Top Bar, Shell Menus & Notifications
- **Adaptive Top Bar**: Fully transparent top bar by default that smoothly transitions to `#1a1a1a` whenever a normal window is maximized on the primary monitor, with the Date & Time button anchored to the far left.
- **Material 3 Expressive Control Centre & Submenus**: Restyles Quick Settings and all expandable submenus (Power Off, Wi-Fi, Bluetooth, Power Mode, etc.) with `#1a1a1a` surfaces, `#25252b` pill tiles, chunky sliders, and `#c8cdfa` lavender active states.
- **Date/Time Panel & Notification Banners**: Applies the same `#1a1a1a` / `#25252b` / `#c8cdfa` aesthetic to the calendar/notifications popover and top-of-screen notification pop-ups.

### Lock Screen
- **Stacked 24-Hour Clock**: Replaces the horizontal lock screen clock with a Googlebook/Pixel-inspired vertically stacked 24-hour clock (hours above minutes) in **Google Sans** above a `#c8cdfa` lavender date.
- **Dark Frosted Backdrop & Controls**: Darkens the lock screen's blurred wallpaper effect and styles the user avatar ring, pill password input (with lavender focus ring), action buttons, and lock screen notifications.

### System-Wide Typography & Dark Theme
- **Google Sans Everywhere**: Bundles and installs the full **Google Sans** (`400`–`700`, normal & italic) and **Google Sans Code** monospace families, configuring GNOME GSettings (`font-name`, `document-font-name`, `monospace-font-name`, `titlebar-font`), user Fontconfig rules (`sans-serif`, `system-ui`, `monospace`, and common Linux UI fonts), GTK4/GTK3 CSS, and GNOME Shell CSS—with automatic backup and restoration when disabled.
- **Optional `#1a1a1a` Dark Window Theme**: Forces `prefer-dark` and injects managed `#1a1a1a` / `#141414` / `#131313` dark theme overrides for GTK4/Libadwaita and GTK3 applications (cleanly removed on disable or toggle off).

### Phone Screen Mirroring (Optional)
- **Automatic Android Mirroring Button**: When `scrcpy` and `adb` are installed and an Android device is connected, a matching slate circular phone icon automatically appears next to the **G** pill button. Clicking it launches (or focuses) `scrcpy`, and the `scrcpy` window is suppressed from cluttering the dock's app icons.

---

## Extension Settings

Configure these live in **Extensions Manager** → **Google Dock Theme** → **Settings**:

- **Dock Layout**: Switch between **Full** (screen-width bottom bar) and **Floating** (centered pill `10px` above the bottom edge).
- **Dock Transparency**: Slider from `0%` (solid `#1a1a1a`) to `100%` (fully transparent), synced across the dock and floating panels.
- **Icon Gap**: Slider from `0 px` to `48 px` controlling spacing between dock app icons.
- **Force `#1a1a1a` Dark Window Theme**: Toggle GTK4/Libadwaita and GTK3 window background overrides on or off.
- **Reset**: Restores all extension settings to their defaults.

---

## Installation

1. Symlink (or copy) this directory into your GNOME Shell extensions folder using the extension UUID (`google-dock-theme@local`):

   ```bash
   ln -s /home/jackfisher/GoogleDockTheme ~/.local/share/gnome-shell/extensions/google-dock-theme@local
   ```

2. If you modify the GSettings schema XML, recompile it:

   ```bash
   glib-compile-schemas /home/jackfisher/GoogleDockTheme/schemas/
   ```

3. **Log out and log back in** (required on Wayland so GNOME Shell loads `metadata.json`, `unlock-dialog` session mode, and compiled schemas), then enable **Google Dock Theme** in **Extensions Manager** or via CLI:

   ```bash
   gnome-extensions enable google-dock-theme@local
   ```

---

## Optional Setup: Phone Screen Mirroring (`scrcpy`)

The dock's phone mirroring button only appears when **`scrcpy`** and **`adb`** are installed and an Android device is connected.

### 1. Install `scrcpy`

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

### 2. Enable USB Debugging on Android

1. Open **Settings → About Phone** and tap **Build Number** 7 times to unlock **Developer Options**.
2. Open **Settings → System → Developer Options** and enable **USB Debugging**.
3. Connect your phone via USB and tap **Allow** on the USB Debugging prompt.
4. A slate circular phone icon will automatically appear next to the **G** pill button in the dock—click it to launch or focus your phone screen.
