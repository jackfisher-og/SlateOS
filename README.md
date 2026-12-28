# SlateOS

**SlateOS** is a GNOME Shell extension (compatible with **GNOME 45–51**) designed to give your Linux desktop a cohesive, Dark Google / Material 3 Expressive aesthetic and workflow.

Rather than changing just the dock, it unifies the entire desktop experience around a deep `#1a1a1a` palette, soft lavender (`#c8cdfa`) accents, system-wide **Google Sans** typography, an always-visible dock, a dedicated launcher and set of quick-access utility panels (file search, system capacity monitor, task manager), and a matching lock screen.

---

## Global Hotkeys

| Hotkey | Action |
| :--- | :--- |
| **`Super`** *(single tap)* | Toggle the floating **Apps Panel** (or close any currently open SlateOS panel / Workspaces View). |
| **`Super` × 2** *(double tap)* | Open GNOME's `#1a1a1a` **Workspaces View**. |
| **`Super + C`** | Toggle the centered **System Capacity** panel (**CPU**, **RAM**, **SSD**, and **GPU** used, maximum, and `%`). |
| **`Super + Alt + Space`** | Toggle the centered **File Search** panel to search files and folders on your system. |
| **`Super + T`** | Toggle the centered **Task Manager** panel listing all running foreground and background tasks. |
| **`Super + Alt + V`** | Toggle the centered **Clipboard History** panel to search, pin, and re-copy recent text snippets. |
| **`Super + X`** *(while dragging a file)* | Open the radial **File Converter Pinwheel** at the cursor; drop onto a format slice to save a converted copy in the original folder. |
| **`Escape`** | Clear the active search/filter input, or close the currently open panel. |

---

## Features

### Dock & App Icons
- **Always-Visible Bottom Dock**: Keeps the dock permanently visible without needing to open the Overview, hiding GNOME's default overview dash.
- **Full & Floating Layouts**: Switch live between **Full** (spans the full width of the screen, flush with the bottom edge, `10px` top corners) and **Floating** (centered pill shape sitting `10px` above the bottom edge).
- **Circular App Badges & Native Circle Detection**: Renders `28px` app icons inside solid `#ffffff` circles (`5px` padding → `38px` total), while automatically detecting natively circular icons (such as Chrome, Spotify, Netflix, and Discord) and displaying them at `38px` without an extra white ring.
- **Custom Open & Focused Indicators**: Replaces GNOME's stock running dot with a subtle `2px` grey dot for open apps and a `2px` rounded grey bar (`75%` icon width) for the focused app, tucked cleanly beneath the icon without increasing dock height.
- **Interactive Hover, Click, Previews & Drag-and-Drop**: Smoothly dims the icon badge on hover, applies a shrink-and-spring-back animation on click, displays live **Hover Window Previews** (with window thumbnails and close buttons) above open dock apps, and smoothly slides neighboring icons out of the way when rearranging pinned apps via drag-and-drop.
- **Slate Google Launcher Pill**: Places a custom slate pill button (`google-white-icon.svg`) on the left side of the dock separated by padded `2px` dividers.

### Apps Panel & Workspaces
- **Floating Alphabetical Apps Panel**: Clicking the **G** pill or tapping **Super** opens a centered `#1a1a1a` 6-column searchable grid of installed applications styled with **Google Sans**. Typing any `https://` URL in the search bar displays an instant card and opens the URL directly in your default browser on `Enter` or click.
- **Native Right-Click App Menus**: Right-clicking any app tile in the Apps Panel opens GNOME's native application context menu (pin/unpin, new window, app details, etc.).
- **Dedicated Workspaces View**: Double-tapping **Super** opens GNOME's Workspaces View against a matching `#1a1a1a` background, while GNOME's built-in App Grid is disabled while the extension is active.

### Quick-Access Utility Panels
- **System Capacity Monitor (`Super + C`)**: Displays a 2×2 dashboard of **CPU**, **RAM**, **SSD**, and **GPU** (NVIDIA, AMD, and Intel telemetry) showing live **Used**, **Maximum**, and **Percentage** capacity with color-coded progress bars. Only polls while open.
- **System File Search & Inline Calculator (`Super + Alt + Space`)**: Spotlight-style centered search bar that searches files and folders across your home directory asynchronously (excluding `.desktop` app launchers and noisy cache/build directories) and evaluates inline math (`145 * 1.2`, `18% of 450`, `sqrt(144)`) and unit conversions (`72f to c`, `10km to mi`, `4gb to mb`) instantaneously at the top of the panel. Supports `Up`/`Down` navigation, `Enter` to open or copy, and `Shift + Enter` (or the folder button) to reveal in Files.
- **Task Manager (`Super + T`)**: Lists all running **Foreground** (windowed apps with icons) and **Background** processes with live CPU % and RAM usage, search filtering, `All` / `Foreground` / `Background` tabs, and **`End`** (`SIGTERM`) / **`Force`** (`SIGKILL` or `Shift + Click`) termination controls (protecting PID 1 and `gnome-shell`).
- **Clipboard History (`Super + Alt + V`)**: ChromeOS-style centered clipboard manager that tracks recent copied text snippets with instant search, pinning, individual delete, clear unpinned, and one-click/Enter re-copy.
- **Built-In Radial File Converter (`Super + X`)**: Click and drag any supported file (or copy it with `Ctrl + C`) and press **`Super + X`** to summon a radial pinwheel centered at the cursor with context-aware target formats (**Images**, **Documents**, **Spreadsheets**, **Presentations**, **PDF**, **Audio**, **Video**, **Data**, and **Archives**). Dropping the file onto a slice creates a non-overwriting converted copy directly in the original folder and reports progress via the top-center status pill.
- **SlateOS / Pixel Touch Keyboard**: Automatically detects touchscreen taps on any text input field (across browsers, Electron/GTK/Qt apps, and GNOME Shell panels) and slides up a clean Material 3 Expressive QWERTY keyboard styled like Pixel Gboard—with a top number row, `?123` and `#+=` symbol layers, Shift/Caps Lock, repeating Backspace, wide pill spacebar, and a Material You accent Enter pill. Dismisses cleanly on tapping outside the keyboard or typing on a physical keyboard.

### Top Bar, Compact Center Status Pills, Menus & Dialogs
- **Adaptive Top Bar & Pill Clusters**: Transparent top bar on the desktop with optional ChromeOS-style translucent `#1a1a1a` pill capsules and accent-styled workspace dots that seamlessly merge into a solid `#1a1a1a` top bar whenever a normal window is maximized, with Date & Time anchored to the far left.
- **Compact Top-Center Status & OSD Pills**: Replaces GNOME's large bottom-center OSD popups with sleek, animated compact pills in the center of the top bar for **Volume** (up/down/mute/unmute), **Mic** (mute/unmute), **Brightness**, **Wi-Fi**, **Bluetooth**, **Aeroplane Mode**, **Do Not Disturb**, **Night Light**, **Power Mode**, **Charging / Unplugged**, and **USB / Bluetooth / Drive Connected & Disconnected** events.
- **Material 3 Expressive Control Centre & Submenus**: Restyles Quick Settings and all expandable submenus (Power Off, Wi-Fi, Bluetooth, Power Mode, etc.) with `#1a1a1a` surfaces, `#25252b` pill tiles, chunky sliders, and synced Material You active accents.
- **Date/Time Panel, Notifications, Switchers & System Dialogs**: Applies the same `#1a1a1a` / `#25252b` / Material You accent styling to the calendar popover, top-of-screen notification banners, Alt+Tab & Workspace switchers, and Power Off / Restart / Polkit authentication dialogs.

### Lock Screen
- **Stacked 24-Hour Clock**: Replaces the horizontal lock screen clock with a Googlebook/Pixel-inspired vertically stacked 24-hour clock (hours above minutes) in **Google Sans** above a `#c8cdfa` lavender date.
- **Dark Frosted Backdrop & Controls**: Darkens the lock screen's blurred wallpaper effect and styles the user avatar ring, pill password input (with lavender focus ring), action buttons, and lock screen notifications.

### System-Wide Typography, Dynamic Material You Accents & Dark Theme
- **Dynamic Material You Accent Engine**: Automatically extracts a pastel Material 3 accent color from your active GNOME wallpaper (updating live when you change wallpapers), or lets you choose from curated presets (**Lavender**, **Pixel Blue**, **Sage Green**, **Peach**, **Rose**) synced across GNOME Shell, Lock Screen, utility panels, and GTK4/GTK3 apps.
- **Google Sans Everywhere**: Bundles and installs the full **Google Sans** (`400`–`700`, normal & italic) and **Google Sans Code** monospace families, configuring GNOME GSettings (`font-name`, `document-font-name`, `monospace-font-name`, `titlebar-font`), user Fontconfig rules (`sans-serif`, `system-ui`, `monospace`, and common Linux UI fonts), GTK4/GTK3 CSS, and GNOME Shell CSS—with automatic backup and restoration when disabled.
- **Optional `#1a1a1a` Dark Window Theme & Accent Sync**: Forces `prefer-dark` and injects managed `#1a1a1a` / `#141414` / `#131313` dark theme overrides plus synced `--accent-bg-color` / `--accent-color` variables for GTK4/Libadwaita and GTK3 applications (cleanly removed on disable or toggle off).

### Phone Screen Mirroring (USB & Wireless Debugging)
- **Automatic USB & Wireless Android Mirroring**: When `scrcpy` and `adb` are installed and an Android device is connected over **USB** or **Wireless Debugging** (including Android 11+ mDNS auto-discovery), a matching slate circular phone icon automatically appears next to the **G** pill button (with an accent ring when wireless). Left-click to launch or focus `scrcpy`, or **right-click** to open the **Wireless Phone Mirroring** panel, switch a USB phone to Wireless TCP/IP in one click, or disconnect. The `scrcpy` window is suppressed from cluttering the dock's app icons.

---

## Extension Settings

Configure these live in **Extensions Manager** → **SlateOS** → **Settings**:

- **Appearance Tab**:
  - **Dock Layout**: Switch between **Full** (screen-width bottom bar) and **Floating** (centered pill `10px` above the bottom edge).
  - **Dock Transparency**: Slider from `0%` (solid `#1a1a1a`) to `100%` (fully transparent), synced across the dock and floating panels.
  - **Icon Gap**: Slider from `0 px` to `48 px` controlling spacing between dock app icons.
  - **Dock Hover Window Previews**: Toggle live window preview popups above open dock icons.
  - **Top Bar Pill Clusters**: Toggle translucent `#1a1a1a` desktop top bar pills.
  - **Material You Accent Color**: Choose **Auto (Wallpaper)** or a preset (**Lavender**, **Pixel Blue**, **Sage Green**, **Peach**, **Rose**).
  - **Force `#1a1a1a` Dark Window Theme**: Toggle GTK4/Libadwaita and GTK3 dark surface and accent overrides.
- **Panels & Shortcuts Tab**:
  - Rebind or reset global shortcuts for **System Capacity**, **File Search**, **Task Manager**, **Clipboard History**, and **File Converter Pinwheel**.
  - Toggle **Clipboard History Tracking**, **Inline Calculator & Unit Converter**, and **SlateOS Touch Keyboard**.
  - Configure **Phone Mirroring (scrcpy)**: toggle **Auto-Connect Wireless Debugging** and **Always Show Phone Button in Dock**, save/connect an `IP:Port`, or pair a new Android 11+ phone with a 6-digit pairing code.

---

## Installation

### Requirements
- **GNOME Shell 45 – 51** (Wayland or X11)
- `git` and `glib-compile-schemas` (included with GLib on most Linux distributions)

### Install from GitHub

1. Clone the repository directly into your GNOME Shell extensions directory using the extension UUID (`slateos@local`):

   ```bash
   mkdir -p ~/.local/share/gnome-shell/extensions
   git clone https://github.com/jackfisher-og/SlateOS.git ~/.local/share/gnome-shell/extensions/slateos@local
   ```

2. Compile the GSettings schema:

   ```bash
   glib-compile-schemas ~/.local/share/gnome-shell/extensions/slateos@local/schemas/
   ```

3. **Log out and log back in** (required on Wayland so GNOME Shell loads `metadata.json`, `unlock-dialog` session mode, and the compiled schema).

4. Enable **SlateOS** using **Extension Manager** or via the terminal:

   ```bash
   gnome-extensions enable slateos@local
   ```

### Updating

```bash
cd ~/.local/share/gnome-shell/extensions/slateos@local
git pull
glib-compile-schemas schemas/
```

Then **log out and log back in** to load the updated extension modules.

### Uninstalling

```bash
gnome-extensions disable slateos@local
rm -rf ~/.local/share/gnome-shell/extensions/slateos@local
```

Disabling the extension automatically restores your previous system fonts, Fontconfig rules, GTK3/GTK4 themes, and GNOME Shell defaults.

---

## Phone Screen Mirroring (`scrcpy` — USB & Wireless Debugging)

The dock includes an optional Android phone mirroring button next to the **G** launcher pill whenever **`scrcpy`** and **`adb`** are installed and a phone is connected via **USB** or **Wireless Debugging** (or always visible if **Always Show Phone Button in Dock** is enabled in Settings). Left-clicking launches or focuses `scrcpy`; right-clicking opens quick actions for **Wireless Debugging Setup…**, **Switch to Wireless (TCP/IP)**, and **Disconnect Wireless**. *Note that USB debugging is noticeably faster and smoother than Wireless.*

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

### Wireless Debugging Setup (Android 11+, No Cable Required)

1. Enable **Developer Options** on your phone (**Settings → About Phone → tap Build Number 7 times**).
2. Connect your phone and PC to the same Wi-Fi network, then go to **Settings → System → Developer Options → Wireless debugging** and turn it on.
3. Tap **Pair device with pairing code** on your phone.
4. Open **Wireless Phone Mirroring** (right-click the dock phone button → **Wireless Debugging Setup…**, or enable **Always Show Phone Button in Dock** and click it, or use **SlateOS Settings → Phone Mirroring → Pair…**).
5. Select the auto-detected pairing address (or type the `IP:Port`) and enter the **6-digit pairing code**, then click **Pair & Connect**.
6. Once paired, SlateOS automatically discovers and connects to your phone over Wi-Fi whenever Wireless Debugging is enabled.

### USB Debugging & One-Click USB → Wireless

1. Enable **USB Debugging** under **Developer Options** and plug your phone into your PC.
2. Tap **Allow** on the **Allow USB debugging?** prompt on your phone.
3. Click the dock phone icon to mirror over USB, or right-click it and choose **Switch to Wireless (TCP/IP)** to switch `adbd` to port `5555` and connect over Wi-Fi so you can unplug the cable.
