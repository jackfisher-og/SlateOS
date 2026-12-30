![SlateOS](assets/SlateOS_banner.png)

# SlateOS

**SlateOS** is a lightweight OS mask for **GNOME Shell (45–51)** that transforms your Linux desktop into a cohesive, Dark Material 3 Expressive experience and workflow.

Built around a deep `#1a1a1a` palette, dynamic Material You wallpaper accents, and system-wide **Google Sans** typography, SlateOS unifies the dock, top bar, Quick Settings, dialogs, lock screen, GTK3/GTK4 apps, and a built-in suite of quick-access desktop utilities—including an Apps Panel, File Search & Inline Calculator, System Capacity Monitor, Task Manager, Clipboard History, Radial File Converter, Touch On-Screen Keyboard, and USB/Wireless Android Phone Mirroring.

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

Disabling SlateOS automatically restores your previous system fonts, Fontconfig rules, GTK3/GTK4 themes, and GNOME Shell defaults.

---

## Global Hotkeys

| Hotkey | Action |
| :--- | :--- |
| **`Super`** *(single tap)* | Toggle the floating **Apps Panel** (or close any currently open SlateOS panel / Workspaces View). |
| **`Super` × 2** *(double tap)* | Open GNOME's `#1a1a1a` **Workspaces View**. |
| **`Super + C`** | Toggle the centered **System Capacity** panel (**CPU**, **RAM**, **SSD**, and **GPU** used, maximum, and `%`). |
| **`Super + Alt + Space`** | Toggle the centered **File Search** panel to search files, calculate math, and convert units. |
| **`Super + T`** | Toggle the centered **Task Manager** panel listing running foreground and background tasks. |
| **`Super + Alt + V`** | Toggle the centered **Clipboard History** panel to search, pin, and re-copy recent text snippets. |
| **`Super + X`** *(while dragging or after copying a file)* | Open the radial **File Converter Pinwheel** at the cursor; drop onto a format slice to save a converted copy in the original folder. |
| **`Super + Alt + Z`** | Toggle the centered **Keyboard Shortcuts** panel listing all registered **SlateOS** and **System** shortcuts. |
| **`Super + Alt + Enter`** | Open the Material 3 **Snap Layouts / Window Tiling** picker for the focused window (also opens automatically when dragging a window to the top edge). |
| **`Ctrl + Alt + Delete`** | Open the centered **Power Options** panel (**Suspend**, **Restart**, **Power Off**, and **Log Out**), overriding GNOME's default logout-only shortcut. |
| **`Escape`** | Clear the active search/filter input, or close the currently open panel. |

---

## Features

### Desktop & Dock
- **Direct First-Workspace Startup**: Automatically dismisses GNOME's default login Overview so your session opens straight onto the first workspace.
- **Always-Visible Bottom Dock**: Keeps the dock permanently visible on the desktop while hiding GNOME's built-in overview dash.
- **Full & Floating Layouts**: Switch live between **Full** (screen-width bottom bar with `10px` top corners) and **Floating** (centered pill floating `10px` above the bottom edge).
- **Circular App Badges & Native Circle Detection**: Renders `28px` icons inside solid `#ffffff` circles (`5px` padding → `38px` total) and automatically detects natively circular icons (such as Chrome, Spotify, Netflix, and Discord) to display them cleanly at `38px` without an extra white ring.
- **Minimal Open & Focused Indicators**: Replaces GNOME's stock running dot with a subtle `2px` grey dot for open apps and a `2px` rounded grey bar (`75%` icon width) for the focused app.
- **Interactive Animations, Hover Previews & Drag-and-Drop**: Smooth hover dimming, click shrink-and-spring feedback, live **Hover Window Previews** (with thumbnails and close buttons), and fluid icon shifting when reordering pinned apps.
- **Slate Launcher Pill & First-Run Welcome**: Features a slate pill launcher button on the left side of the dock and a centered welcome pop-up on first launch with **Continue** and **Do not show again** actions.

### Launcher & Workspaces
- **Floating Alphabetical Apps Panel**: Clicking the launcher pill or tapping **`Super`** opens a centered `0.90`-opacity 6-column searchable grid of installed apps with an optional **Recent & Frequent** top strip of your 6 most-used apps. The search bar stays unfocused on open (activating on tap or as soon as you start typing), and typing any `https://` URL or web query lets you open or search directly in your default browser.
- **Native Right-Click App Menus**: Right-clicking any app tile opens GNOME's native application context menu (pin/unpin, new window, app details, etc.).
- **Dedicated Workspaces View**: Double-tapping **`Super`** opens GNOME's Workspaces View against a matching `#1a1a1a` background, while GNOME's built-in App Grid is disabled.

### Utility Panels & Touch Input
- **System Capacity Monitor (`Super + C`)**: Live 2×2 dashboard of **CPU**, **RAM**, **SSD**, and **GPU** (NVIDIA, AMD, and Intel telemetry) showing **Used**, **Maximum**, and **Percentage** with color-coded progress bars (polls only while open).
- **File Search, Inline Calculator & Unit Converter (`Super + Alt + Space`)**: Asynchronous home-directory file and folder search (excluding `.desktop` launchers and cache/build folders) with instant inline math (`145 * 1.2`, `18% of 450`, `sqrt(144)`) and unit conversions (`72f to c`, `10km to mi`, `4gb to mb`). Press `Enter` to open/copy or `Shift + Enter` to reveal in Files.
- **Task Manager (`Super + T`)**: Lists running **Foreground** and **Background** processes with live CPU % and RAM usage, search filtering, `All` / `Foreground` / `Background` tabs, and **`End`** (`SIGTERM`) / **`Force`** (`SIGKILL` or `Shift + Click`) controls (protecting PID 1 and `gnome-shell`).
- **Clipboard History (`Super + Alt + V`)**: Tracks recently copied text snippets with instant search, pinning, individual delete, clear unpinned, and one-click/`Enter` re-copy.
- **Radial File Converter Pinwheel (`Super + X`)**: Drag (or copy) a supported file and press **`Super + X`** to open a context-aware radial converter at the cursor supporting **Images**, **Documents**, **Spreadsheets**, **Presentations**, **PDF**, **Audio**, **Video**, **Data**, and **Archives**—saving a non-overwriting converted copy in the original folder.
- **Snap Layouts / Window Tiling (`Super + Alt + Enter` or Drag Window to Top Edge)**: Frosted Material 3 drop-down tiling bar with 6 layouts (**Halves `50/50`**, **Primary + Side `66/34`**, **Thirds `33/33/33`**, **Quarters `2×2`**, **Focus Center `70%`**, and **Full Work Area**), live animated desktop ghost previews, keyboard (`Arrows`, `1`–`6`, `Enter`) and drag-and-drop snapping, multi-monitor work-area awareness, configurable tiling gap (`0–24 px`), and automatic pre-snap window size restore when dragging away.
- **Keyboard Shortcuts Panel (`Super + Alt + Z`)**: Centered searchable reference listing all registered shortcuts across two tabs—**SlateOS** (live extension bindings and built-in actions) and **System** (GNOME Shell, Windows & Workspaces, Window Tiling, Media/System keys, Accessibility, and Custom Shortcuts)—with crisp keycap badges and `Tab` switching.
- **Power Options Panel (`Ctrl + Alt + Delete`)**: Overrides GNOME's default logout-only `Ctrl + Alt + Delete` shortcut with a centered panel offering **Suspend**, **Restart**, **Power Off**, and **Log Out** (with keyboard arrow/Enter navigation and automatic restoration of GNOME's default binding on disable).
- **Android Quick Share Drop-Down**: Drag any file(s) to the top edge of the screen to slide down a centered **Quick Share** panel listing nearby Android devices on your Wi-Fi network (with Quick Share set to *Everyone*). Drop onto a device card to send directly over Android's encrypted Quick Share protocol (UKEY2 + AES-256-CBC) with live 4-digit PIN verification and progress bar—and receive incoming files from your phone straight into `~/Downloads`.
- **SlateOS / Pixel Touch Keyboard**: Automatically detects touchscreen taps on text inputs across browsers, Electron/GTK/Qt apps, and GNOME Shell panels, sliding up a Material 3 Expressive QWERTY touch keyboard with number strip, `?123` / `#+=` symbol layers, Shift/Caps Lock, repeating Backspace, and a Material You accent Enter pill. Dismisses automatically on physical keyboard input or outside taps.

### Top Bar, Status Pills, Menus & Lock Screen
- **Adaptive Top Bar & Pill Clusters**: Transparent desktop top bar with optional translucent `#1a1a1a` pill clusters and accent workspace dots that merge seamlessly into a solid `#1a1a1a` bar whenever a window is maximized, with Date & Time anchored to the far left.
- **Compact Top-Center Status & OSD Pills**: Replaces GNOME's large bottom OSD popups with animated compact pills in the top center for **Volume**, **Mic**, **Brightness**, **Wi-Fi**, **Bluetooth**, **Aeroplane Mode**, **Do Not Disturb**, **Night Light**, **Power Mode**, **Charging / Unplugged**, and **USB / Bluetooth / Drive** events.
- **Material 3 Expressive Menus & Dialogs**: Restyles Quick Settings, expandable submenus, the calendar/notification popover, notification banners, Alt+Tab & Workspace switchers, and system modal dialogs (Power Off, Restart, Polkit auth) with unified `#1a1a1a` / `#25252b` surfaces and synced Material You accents.
- **Dark Stacked-Clock Lock Screen**: Replaces the horizontal lock screen clock with a vertically stacked 24-hour clock in **Google Sans** above an accent-colored date, paired with a darkened frosted backdrop, ringed avatar, pill password entry, and themed lock screen notifications.

### Theme, Dynamic Material You Accents & Typography
- **Dynamic Material You Accent Engine**: Automatically extracts a pastel Material 3 accent color from your active wallpaper (updating live on wallpaper changes), or lets you pick from curated presets (**Lavender**, **Pixel Blue**, **Sage Green**, **Peach**, **Rose**) synced across GNOME Shell, Lock Screen, panels, and GTK3/GTK4 apps.
- **Google Sans Everywhere**: Bundles and installs **Google Sans** (`400`–`700`, normal & italic) and **Google Sans Code**, configuring GNOME GSettings, user Fontconfig rules, GTK3/GTK4 CSS, and GNOME Shell CSS with automatic backup and restoration on disable.
- **Light & Dark Theme Engine**: Switch live between **Dark** (`#1a1a1a` default) and **Light** (`#F7F7F7`) themes across the dock, top bar, Quick Settings, Date Menu, Overview, Lock Screen, all SlateOS panels, Material You accents, and GTK4/Libadwaita & GTK3 apps.

---

## Extension Settings

Configure everything live in **Extension Manager** → **SlateOS** → **Settings**:

### Appearance Tab
- **Dock Layout**: Switch between **Full** and **Floating**.
- **Auto Hide Dock**: Hide the dock automatically only when a window is maximized so apps use the full screen height; stays visible when no window is maximized, and slides up on top of maximized windows when moving the cursor to the bottom edge (off by default).
- **Dock Transparency**: Slider from `0%` (solid dock / `0.90`-opacity panels) to `100%` (fully transparent), synced across the dock and floating panels.
- **Frosted-Glass Panel Blur**: Toggle subtle background blur (`Shell.BlurEffect`) behind translucent panels, Quick Settings, Date Menu, and the dock.
- **Icon Gap**: Slider from `0 px` to `48 px` controlling spacing between dock icons.
- **Dock Hover Window Previews**: Toggle live window preview popups above open dock icons.
- **Top Bar Pill Clusters**: Toggle translucent desktop top bar pills.
- **Recent Apps Strip in Apps Panel**: Toggle the top 6-app frequent/recent launch row inside the Apps Panel.
- **Material You Accent Color**: Choose **Auto (Wallpaper)** or a preset (**Lavender**, **Pixel Blue**, **Sage Green**, **Peach**, **Rose**).
- **Theme & Auto Schedule**: Switch between **Dark** (default, `#1a1a1a`) and **Light** (`#F7F7F7`), or enable **Auto Schedule Light / Dark** with custom daily start times.
- **Backup & Restore**: One-click **Export Settings…** and **Import Settings…** to save or restore all SlateOS preferences and custom hotkeys as JSON.

### Panels & Shortcuts Tab
- **Global Hotkeys**: Rebind or reset shortcuts for **System Capacity**, **File Search**, **Task Manager**, **Clipboard History**, **File Converter Pinwheel**, **Power Options**, **Keyboard Shortcuts**, and **Snap Layouts Picker**.
- **Utility Features**: Toggle **Clipboard History Tracking**, **Inline Calculator & Unit Converter**, **SlateOS Touch Keyboard**, and **Snap Layouts / Window Tiling** (with configurable **Window Tiling Gap**).
- **Phone Mirroring (`scrcpy`)**: Toggle **Auto-Connect Wireless Debugging** and **Always Show Phone Button in Dock**, save/connect a Wireless Debugging `IP:Port`, or pair a new Android 11+ phone with a 6-digit pairing code.
- **Quick Share (Android)**: Toggle the drag-to-top **Quick Share Drop-Down**, enable/disable receiving files from nearby Android devices into `~/Downloads`, and customize your PC's visible device name.

---

## Phone Screen Mirroring (`scrcpy` — USB & Wireless Debugging)

When **`scrcpy`** and **`adb`** are installed, a slate circular phone button automatically appears next to the launcher pill whenever an Android phone is connected over **USB** or **Wireless Debugging** (with an accent border when connected wirelessly, or always visible if **Always Show Phone Button in Dock** is enabled).

- **Left-click**: Launch or focus `scrcpy` (or open **Wireless Phone Mirroring** if disconnected).
- **Right-click**: Switch between connected USB/Wireless devices, open **Wireless Debugging Setup…**, run **Switch to Wireless (TCP/IP)**, **Disconnect Wireless**, or **Rescan Devices**.
- The `scrcpy` window is kept out of the dock's app list. *Note that USB debugging is noticeably faster and smoother than Wireless.*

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
4. Open **Wireless Phone Mirroring** (right-click the dock phone button → **Wireless Debugging Setup…**, enable **Always Show Phone Button in Dock** and click it, or use **SlateOS Settings → Phone Mirroring → Pair…**).
5. Select the auto-detected pairing address (or type the `IP:Port`) and enter the **6-digit pairing code**, then click **Pair & Connect**.
6. Once paired, SlateOS automatically discovers and connects to your phone over Wi-Fi whenever Wireless Debugging is enabled.

### USB Debugging & One-Click USB → Wireless

1. Enable **USB Debugging** under **Developer Options** and plug your phone into your PC.
2. Tap **Allow** on the **Allow USB debugging?** prompt on your phone.
3. Click the dock phone icon to mirror over USB, or right-click it and choose **Switch to Wireless (TCP/IP)** to switch `adbd` to port `5555` and connect over Wi-Fi so you can unplug the cable.
