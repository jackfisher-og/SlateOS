import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { PhoneMirrorManager } from '../features/phoneMirror.js';
import { applyPanelBlur } from './modalPanelBase.js';

const ICON_SIZE = 28;
const ICON_PADDING = 5;
const CIRCULAR_ICON_SIZE = ICON_SIZE + ICON_PADDING * 2;
const SHOW_APPS_ICON_SIZE = 20;
const PHONE_ICON_SIZE = 22;
const SHOW_APPS_ICON_COLOR = '#98a8be';
const SHOW_APPS_ICON_COLOR_LIGHT = '#4e5f78';
const ANALYSIS_SIZE = 48;
const CIRCULAR_CACHE_VERSION = 1;
const CIRCULAR_CACHE_SAVE_DELAY_MS = 1200;

function getCircularCachePath() {
    return GLib.build_filenamev([
        GLib.get_user_cache_dir(),
        'slateos',
        'circular-icons.json',
    ]);
}

function getActiveIconThemeName() {
    try {
        const iface = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        return iface.get_string('icon-theme') || 'Adwaita';
    } catch {
        return 'Adwaita';
    }
}

function getAppIconSignature(app) {
    try {
        return app?.get_app_info?.()?.get_icon?.()?.to_string?.() ?? '';
    } catch {
        return '';
    }
}

export function isScrcpyApp(app) {
    if (!app)
        return false;

    const id = (app.get_id?.() ?? '').toLowerCase();
    if (id === 'scrcpy' || id === 'scrcpy.desktop' || id.includes('scrcpy'))
        return true;

    const name = (app.get_name?.() ?? '').toLowerCase();
    if (name === 'scrcpy')
        return true;

    const exec = (app.get_app_info?.()?.get_executable?.() ?? '').toLowerCase();
    if (exec === 'scrcpy' || exec.endsWith('/scrcpy'))
        return true;

    const windows = app.get_windows?.() ?? [];
    if (windows.length > 0 && windows.every(win => {
        const wmClass = (win.get_wm_class?.() ?? '').toLowerCase();
        const wmInstance = (win.get_wm_class_instance?.() ?? '').toLowerCase();
        return wmClass === 'scrcpy' || wmInstance === 'scrcpy';
    })) {
        return true;
    }

    return false;
}

function isPixbufCircular(pixbuf) {
    if (!pixbuf || !pixbuf.get_has_alpha())
        return false;

    const width = pixbuf.get_width();
    const height = pixbuf.get_height();
    if (width < 12 || height < 12)
        return false;

    const pixels = pixbuf.get_pixels();
    const rowstride = pixbuf.get_rowstride();
    const nChannels = pixbuf.get_n_channels();
    if (nChannels < 4)
        return false;

    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;

    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        const rowOffset = y * rowstride;
        for (let x = 0; x < width; x++) {
            const alpha = pixels[rowOffset + x * nChannels + 3];
            if (alpha >= 128) {
                mask[y * width + x] = 1;
                if (x < minX)
                    minX = x;
                if (x > maxX)
                    maxX = x;
                if (y < minY)
                    minY = y;
                if (y > maxY)
                    maxY = y;
            }
        }
    }

    if (maxX < minX || maxY < minY)
        return false;

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < 12 || bh < 12)
        return false;

    const aspect = Math.min(bw, bh) / Math.max(bw, bh);
    if (aspect < 0.90)
        return false;

    const rowMin = new Int32Array(height).fill(width);
    const rowMax = new Int32Array(height).fill(-1);
    const colMin = new Int32Array(width).fill(height);
    const colMax = new Int32Array(width).fill(-1);

    for (let y = minY; y <= maxY; y++) {
        const rowIdx = y * width;
        for (let x = minX; x <= maxX; x++) {
            if (mask[rowIdx + x]) {
                if (x < rowMin[y])
                    rowMin[y] = x;
                if (x > rowMax[y])
                    rowMax[y] = x;
                if (y < colMin[x])
                    colMin[x] = y;
                if (y > colMax[x])
                    colMax[x] = y;
            }
        }
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const r = (bw + bh) / 4;
    const r2 = r * r;

    let intersection = 0;
    let union = 0;
    let diskArea = 0;
    let rawInDisk = 0;

    for (let y = minY; y <= maxY; y++) {
        const dy = y - cy;
        const dy2 = dy * dy;
        const rowIdx = y * width;
        for (let x = minX; x <= maxX; x++) {
            const dx = x - cx;
            const inDisk = dx * dx + dy2 <= r2;
            const inSilhouette =
                x >= rowMin[y] && x <= rowMax[y] &&
                y >= colMin[x] && y <= colMax[x];

            if (inDisk) {
                diskArea++;
                if (mask[rowIdx + x])
                    rawInDisk++;
            }

            if (inDisk && inSilhouette)
                intersection++;
            if (inDisk || inSilhouette)
                union++;
        }
    }

    if (union === 0 || diskArea === 0)
        return false;

    const iou = intersection / union;
    const fillRatio = rawInDisk / diskArea;
    return iou >= 0.93 && fillRatio >= 0.55;
}

export const SlateOSDash = GObject.registerClass(
class SlateOSDash extends Dash.Dash {
    _init(settings, extensionPath, onLayoutChanged, previewCallbacks = null, phoneCallbacks = null) {
        this._settings = settings;
        this._extensionPath = extensionPath;
        this._onLayoutChanged = onLayoutChanged;
        this._previewCallbacks = previewCallbacks;
        this._phoneCallbacks = phoneCallbacks;
        this._phoneMenu = null;
        this._phoneMenuManager = null;

        super._init();

        this.add_style_class_name('slateos');

        this.set({
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });

        if (this._background) {
            this._background.set({
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                reactive: true,
            });
        }

        if (this._box) {
            this._box.reactive = true;
            this._box._delegate = this;
        }

        if (this._dashContainer) {
            this._dashContainer._delegate = null;
            this._dashContainer.set({
                x_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
            });

            if (this._showAppsIcon && this._showAppsIcon.get_parent() === this._dashContainer) {
                this._dashContainer.set_child_at_index(this._showAppsIcon, 0);

                this._setupPhoneMirrorButton();

                this._appsDivider = new St.Widget({
                    style_class: 'slateos-apps-divider',
                    y_expand: true,
                    reactive: false,
                });
                const dividerIndex = this._phoneContainer ? 2 : 1;
                this._dashContainer.insert_child_at_index(this._appsDivider, dividerIndex);
            }
        }

        this._circularCache = new Map(); // appId -> { icon: string, circular: boolean }
        this._circularCacheTheme = getActiveIconThemeName();
        this._circularCacheDirty = false;
        this._circularCacheSaveId = 0;
        this._iconTheme = null;
        this._loadCircularCacheFromDisk();

        this.connect('destroy', () => {
            Shell.WindowTracker.get_default().disconnectObject(this);
            Shell.AppSystem.get_default().disconnectObject(this);
            St.TextureCache.get_default().disconnectObject(this);
            if (this._circularCacheSaveId) {
                GLib.Source.remove(this._circularCacheSaveId);
                this._circularCacheSaveId = 0;
            }
            if (this._circularCacheDirty)
                this._flushCircularCacheToDisk();
            this._circularCache.clear();
            this._iconTheme = null;
            this._googleLauncherGIcon = null;
            this._googlePill = null;
            this._closePhoneMenu();
            this._phoneMenuManager = null;
            if (this._phoneMirror) {
                this._phoneMirror.destroy();
                this._phoneMirror = null;
            }
            this._phoneCallbacks = null;
            this._phoneContainer = null;
            this._phoneButton = null;
            this._phoneCircle = null;
            this._extensionPath = null;
            this._settings = null;
            this._onLayoutChanged = null;
        });

        Shell.WindowTracker.get_default().connectObject(
            'notify::focus-app', () => this.updateIndicators(),
            this
        );

        Shell.AppSystem.get_default().connectObject(
            'app-state-changed', () => this.updateIndicators(),
            this
        );

        St.TextureCache.get_default().connectObject(
            'icon-theme-changed', () => {
                this._circularCache.clear();
                this._circularCacheTheme = getActiveIconThemeName();
                this._circularCacheDirty = true;
                this._scheduleSaveCircularCache();
                this._iconTheme = null;
                this._adjustIconSize();
            },
            this
        );

        this.iconSize = ICON_SIZE;
        this._setupGoogleShowAppsIcon();
        this.applyDockMode();
        this.applyIconGap();
        this._adjustIconSize();

        this._phoneMirror = new PhoneMirrorManager({
            settings: this._settings,
            onDeviceChanged: (device, devices) => this._onPhoneDeviceChanged(device, devices),
            onNotify: opts => this._phoneCallbacks?.onNotify?.(opts),
            onRequestWirelessSetup: () => this._phoneCallbacks?.onOpenWirelessSetup?.(),
        });
        this.syncPhoneButtonVisibility();
    }

    get phoneMirror() {
        return this._phoneMirror;
    }

    syncPhoneButtonVisibility() {
        this._onPhoneDeviceChanged(
            this._phoneMirror?.currentDevice ?? null,
            this._phoneMirror?.devices ?? []
        );
    }

    isFloating() {
        return this._settings?.get_string('dock-mode') === 'floating';
    }

    _isLightTheme() {
        return this._settings?.get_string('theme-mode') === 'light';
    }

    _getIconColor() {
        return this._isLightTheme() ? SHOW_APPS_ICON_COLOR_LIGHT : SHOW_APPS_ICON_COLOR;
    }

    applyThemeMode() {
        const iconColor = this._getIconColor();
        if (this._googleIcon) {
            const googleGIcon = this._loadColoredSvgIcon('google-white-icon.svg', iconColor);
            if (googleGIcon) {
                this._googleLauncherGIcon = googleGIcon;
                this._googleIcon.gicon = googleGIcon;
            }
        }
        if (this._phoneIcon) {
            const phoneGIcon = this._loadColoredSvgIcon(
                'mobile_24dp_E3E3E3_FILL0_wght400_GRAD0_opsz24.svg',
                iconColor
            );
            if (phoneGIcon)
                this._phoneIcon.gicon = phoneGIcon;
        }
        this.applyTransparency();
    }

    applyDockMode() {
        if (!this._settings)
            return;

        const floating = this.isFloating();

        if (floating) {
            this.add_style_class_name('floating');
            this.set({
                x_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
            });
            if (this._background) {
                this._background.set({
                    x_expand: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.END,
                });
            }
        } else {
            this.remove_style_class_name('floating');
            this.set({
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
            });
            if (this._background) {
                this._background.set({
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                    y_align: Clutter.ActorAlign.FILL,
                });
            }
        }

        this.applyTransparency();
        this.queue_relayout();
        this._onLayoutChanged?.();
    }

    _setupPhoneMirrorButton() {
        this._phoneContainer = new Dash.DashItemContainer();
        this._phoneContainer.add_style_class_name('slateos-phone-item');

        const phoneGIcon = this._loadColoredSvgIcon(
            'mobile_24dp_E3E3E3_FILL0_wght400_GRAD0_opsz24.svg',
            this._getIconColor()
        );

        this._phoneIcon = new St.Icon({
            style_class: 'slateos-phone-icon',
            ...(phoneGIcon ? { gicon: phoneGIcon } : { icon_name: 'phone-symbolic' }),
            icon_size: PHONE_ICON_SIZE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._phoneCircle = new St.Bin({
            style_class: 'slateos-phone-circle',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
            child: this._phoneIcon,
        });
        this._phoneCircle.set_pivot_point(0.5, 0.5);

        this._phoneButton = new St.Button({
            style_class: 'slateos-app-button slateos-phone-button',
            can_focus: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._phoneCircle,
        });

        this._phoneContainer.setChild(this._phoneButton);
        this._phoneContainer.show(false);
        this._phoneContainer.visible = false;

        this._phoneContainer.setLabelText('Mirror Phone');
        if (this._phoneContainer.label)
            this._phoneContainer.label.add_style_class_name('slateos-tooltip');

        this._phoneButton.connect('notify::hover', () => {
            if (this._phoneButton.hover)
                this._phoneContainer.showLabel();
            else
                this._phoneContainer.hideLabel();
        });

        this._phoneButton.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === 3) {
                this._phoneContainer.hideLabel();
                this._openPhoneContextMenu();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._phoneButton.connect('clicked', () => {
            this._phoneContainer.hideLabel();
            this._closePhoneMenu();
            this._phoneMirror?.launch();
        });

        this._attachClickSpring(this._phoneButton, () => this._phoneCircle);
        this._dashContainer.insert_child_at_index(this._phoneContainer, 1);
    }

    _closePhoneMenu() {
        const menu = this._phoneMenu;
        if (!menu)
            return;
        this._phoneMenu = null;
        if (menu.isOpen)
            menu.close(BoxPointer.PopupAnimation.NONE);
        this._phoneMenuManager?.removeMenu(menu);
        menu.destroy();
    }

    _openPhoneContextMenu() {
        this._closePhoneMenu();
        if (!this._phoneButton || !this._phoneMirror?.isAvailable)
            return;

        if (!this._phoneMenuManager)
            this._phoneMenuManager = new PopupMenu.PopupMenuManager(this._phoneButton);

        const menu = new PopupMenu.PopupMenu(this._phoneButton, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('slateos-phone-menu');
        if (menu.box) {
            menu.box.set_style(
                this._isLightTheme() ? 'background-color: #f7f7f7;' : 'background-color: #1a1a1a;'
            );
        }

        const devices = this._phoneMirror.devices;
        if (devices.length > 0) {
            for (const dev of devices) {
                const name = dev.model || dev.serial;
                const mode = dev.transport === 'wireless' ? 'Wireless' : 'USB';
                const itemLabel = dev.state === 'unauthorized'
                    ? `${name} (${mode} — Authorize on Phone)`
                    : `Mirror ${name} (${mode})`;
                menu.addAction(itemLabel, () => this._phoneMirror?.launch(dev));
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        const usbDev = this._phoneMirror.usbDevice;
        if (usbDev) {
            menu.addAction('Switch to Wireless (TCP/IP)', () => {
                this._phoneMirror?.enableWirelessFromUsb(usbDev);
            });
        }

        menu.addAction('Wireless Debugging Setup…', () => {
            this._phoneCallbacks?.onOpenWirelessSetup?.();
        });

        if (this._phoneMirror.hasWirelessDevice) {
            menu.addAction('Disconnect Wireless', () => {
                this._phoneMirror?.disconnectWireless();
            });
        }

        menu.addAction('Rescan Devices', () => {
            this._phoneMirror?.refreshNow({ triggerWirelessAutoConnect: true });
        });

        Main.uiGroup.add_child(menu.actor);
        this._phoneMenuManager.addMenu(menu);
        this._phoneMenu = menu;

        menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen)
                return;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._phoneMenu === menu) {
                    this._phoneMenu = null;
                    this._phoneMenuManager?.removeMenu(menu);
                    menu.destroy();
                }
                return GLib.SOURCE_REMOVE;
            });
        });

        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _onPhoneDeviceChanged(device, _devices = []) {
        if (!this._phoneContainer)
            return;

        let alwaysShow = false;
        try {
            alwaysShow = Boolean(
                this._phoneMirror?.isAvailable &&
                this._settings?.get_boolean('phone-always-show-button')
            );
        } catch {
            alwaysShow = false;
        }

        if (!device && !alwaysShow) {
            this._phoneContainer.hideLabel();
            this._phoneContainer.visible = false;
            this._phoneCircle?.remove_style_class_name('wireless');
            this._phoneCircle?.remove_style_class_name('disconnected');
        } else {
            let label;
            if (!device) {
                label = 'Connect Phone Wirelessly';
                this._phoneCircle?.remove_style_class_name('wireless');
                this._phoneCircle?.add_style_class_name('disconnected');
            } else if (device.state === 'unauthorized') {
                label = device.transport === 'wireless'
                    ? 'Authorize Wireless Debugging on Phone'
                    : 'Authorize USB Debugging on Phone';
                this._phoneCircle?.remove_style_class_name('disconnected');
                if (device.transport === 'wireless')
                    this._phoneCircle?.add_style_class_name('wireless');
                else
                    this._phoneCircle?.remove_style_class_name('wireless');
            } else {
                const name = device.model ? `Mirror ${device.model}` : 'Mirror Phone';
                const mode = device.transport === 'wireless' ? 'Wireless' : 'USB';
                label = `${name} (${mode})`;
                this._phoneCircle?.remove_style_class_name('disconnected');
                if (device.transport === 'wireless')
                    this._phoneCircle?.add_style_class_name('wireless');
                else
                    this._phoneCircle?.remove_style_class_name('wireless');
            }

            this._phoneContainer.setLabelText(label);
            if (this._phoneContainer.label &&
                !this._phoneContainer.label.has_style_class_name('slateos-tooltip'))
                this._phoneContainer.label.add_style_class_name('slateos-tooltip');
            this._phoneContainer.visible = true;
            this._phoneContainer.show(true);
        }

        this.queue_relayout();
        this._onLayoutChanged?.();
    }

    _loadColoredSvgIcon(filename, fillColor) {
        if (!this._extensionPath || !filename)
            return null;

        try {
            const svgPath = GLib.build_filenamev([this._extensionPath, 'assets', 'icons', filename]);
            const file = Gio.File.new_for_path(svgPath);
            if (!file.query_exists(null))
                return null;

            const [, bytes] = file.load_contents(null);
            let svgText = new TextDecoder('utf-8').decode(bytes);
            if (!/\bwidth\s*=/i.test(svgText)) {
                svgText = svgText.replace(
                    /<svg\b/i,
                    '<svg width="512" height="512"'
                );
            }
            if (/fill="[^"]*"/i.test(svgText)) {
                svgText = svgText.replace(/fill="[^"]*"/gi, `fill="${fillColor}"`);
            } else {
                svgText = svgText.replace(/<(path|polygon|rect|circle|ellipse|polyline)\b/gi, `<$1 fill="${fillColor}"`);
            }

            const glibBytes = GLib.Bytes.new(new TextEncoder().encode(svgText));
            return Gio.BytesIcon.new(glibBytes);
        } catch (e) {
            console.error(`[SlateOS] Failed to load ${filename}: ${e.message}`);
            return null;
        }
    }

    _loadGoogleLauncherIcon() {
        if (this._googleLauncherGIcon !== undefined)
            return this._googleLauncherGIcon;

        this._googleLauncherGIcon = this._loadColoredSvgIcon(
            'google-white-icon.svg',
            this._getIconColor()
        );
        return this._googleLauncherGIcon;
    }

    _setupGoogleShowAppsIcon() {
        const toggleButton = this._showAppsIcon?.toggleButton;
        const googleGIcon = this._loadGoogleLauncherIcon();
        if (!toggleButton || !googleGIcon)
            return;

        this._googleIcon = new St.Icon({
            style_class: 'slateos-show-apps-icon',
            gicon: googleGIcon,
            icon_size: SHOW_APPS_ICON_SIZE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._googlePill = new St.Bin({
            style_class: 'slateos-show-apps-pill',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
            child: this._googleIcon,
        });
        this._googlePill.set_pivot_point(0.5, 0.5);

        toggleButton.set_child(this._googlePill);

        // Rebind Dash's background sizerBox height to our 38px pill so dock height stays exact
        const sizerBox = this._background?.get_first_child?.();
        if (sizerBox) {
            sizerBox.clear_constraints();
            sizerBox.add_constraint(new Clutter.BindConstraint({
                source: this._googlePill,
                coordinate: Clutter.BindCoordinate.HEIGHT,
            }));
            sizerBox.add_constraint(new Clutter.BindConstraint({
                source: this._dashContainer,
                coordinate: Clutter.BindCoordinate.WIDTH,
            }));
        }
    }

    _getIconTheme() {
        if (!this._iconTheme) {
            try {
                if (typeof St.IconTheme?.get_default === 'function')
                    this._iconTheme = St.IconTheme.get_default();
                else if (typeof St.IconTheme === 'function')
                    this._iconTheme = new St.IconTheme();
            } catch {
                this._iconTheme = null;
            }
        }
        return this._iconTheme;
    }

    _findIconFileInXdgDirs(iconName) {
        if (!iconName)
            return null;

        if (GLib.path_is_absolute(iconName) && GLib.file_test(iconName, GLib.FileTest.EXISTS))
            return iconName;

        const userDataDir = GLib.get_user_data_dir();
        const dataDirs = [
            userDataDir,
            GLib.build_filenamev([userDataDir, 'flatpak/exports/share']),
            ...GLib.get_system_data_dirs(),
        ];
        const subdirs = [
            'icons/hicolor/scalable/apps',
            'icons/hicolor/256x256/apps',
            'icons/hicolor/128x128/apps',
            'icons/hicolor/64x64/apps',
            'icons/hicolor/48x48/apps',
            'pixmaps',
        ];
        const exts = ['.svg', '.png', ''];

        for (const baseDir of dataDirs) {
            for (const sub of subdirs) {
                for (const ext of exts) {
                    const candidate = GLib.build_filenamev([baseDir, sub, `${iconName}${ext}`]);
                    if (GLib.file_test(candidate, GLib.FileTest.IS_REGULAR))
                        return candidate;
                }
            }
        }

        return null;
    }

    _loadAppIconPixbuf(app) {
        const gicon = app?.get_app_info?.()?.get_icon?.();
        if (!gicon)
            return null;

        try {
            if (gicon instanceof Gio.FileIcon) {
                const filePath = gicon.get_file()?.get_path();
                if (filePath && GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
                    return GdkPixbuf.Pixbuf.new_from_file_at_scale(
                        filePath, ANALYSIS_SIZE, ANALYSIS_SIZE, true
                    );
                }
            }

            if (gicon instanceof Gio.BytesIcon) {
                const loader = new GdkPixbuf.PixbufLoader();
                loader.write_bytes(gicon.get_bytes());
                loader.close();
                const raw = loader.get_pixbuf();
                if (raw) {
                    return raw.scale_simple(
                        ANALYSIS_SIZE, ANALYSIS_SIZE, GdkPixbuf.InterpType.BILINEAR
                    );
                }
            }

            const iconTheme = this._getIconTheme();
            let filePath = null;

            if (iconTheme) {
                try {
                    if (typeof iconTheme.lookup_by_gicon === 'function') {
                        const info = iconTheme.lookup_by_gicon(gicon, 64, 0);
                        filePath = info?.get_filename?.() ?? null;
                    }
                } catch {
                    filePath = null;
                }

                if (!filePath && typeof gicon.get_names === 'function' &&
                    typeof iconTheme.lookup_icon === 'function') {
                    for (const name of gicon.get_names()) {
                        try {
                            const info = iconTheme.lookup_icon(name, 64, 0);
                            const found = info?.get_filename?.();
                            if (found) {
                                filePath = found;
                                break;
                            }
                        } catch {
                            // Try next icon name
                        }
                    }
                }
            }

            if (!filePath && typeof gicon.get_names === 'function') {
                for (const name of gicon.get_names()) {
                    const found = this._findIconFileInXdgDirs(name);
                    if (found) {
                        filePath = found;
                        break;
                    }
                }
            }

            if (filePath && GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
                return GdkPixbuf.Pixbuf.new_from_file_at_scale(
                    filePath, ANALYSIS_SIZE, ANALYSIS_SIZE, true
                );
            }
        } catch {
            return null;
        }

        return null;
    }

    _loadCircularCacheFromDisk() {
        try {
            const cachePath = getCircularCachePath();
            if (!GLib.file_test(cachePath, GLib.FileTest.IS_REGULAR))
                return;

            const [ok, bytes] = GLib.file_get_contents(cachePath);
            if (!ok || !bytes)
                return;

            const data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            if (
                !data ||
                data.version !== CIRCULAR_CACHE_VERSION ||
                data.iconTheme !== this._circularCacheTheme ||
                typeof data.entries !== 'object' ||
                !data.entries
            )
                return;

            for (const [appId, entry] of Object.entries(data.entries)) {
                if (entry && typeof entry.circular === 'boolean') {
                    this._circularCache.set(appId, {
                        icon: typeof entry.icon === 'string' ? entry.icon : '',
                        circular: entry.circular,
                    });
                }
            }
        } catch {
            // Corrupt or unreadable cache; rebuild lazily
        }
    }

    _scheduleSaveCircularCache() {
        if (this._circularCacheSaveId)
            return;

        this._circularCacheSaveId = GLib.timeout_add(
            GLib.PRIORITY_LOW,
            CIRCULAR_CACHE_SAVE_DELAY_MS,
            () => {
                this._circularCacheSaveId = 0;
                this._flushCircularCacheToDisk();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _flushCircularCacheToDisk() {
        if (!this._circularCacheDirty)
            return;

        this._circularCacheDirty = false;
        try {
            const cachePath = getCircularCachePath();
            GLib.mkdir_with_parents(GLib.path_get_dirname(cachePath), 0o755);

            const entries = {};
            for (const [appId, entry] of this._circularCache.entries())
                entries[appId] = entry;

            const payload = JSON.stringify({
                version: CIRCULAR_CACHE_VERSION,
                iconTheme: this._circularCacheTheme,
                entries,
            });
            GLib.file_set_contents(cachePath, payload);
        } catch {
            // Ignore cache write errors
        }
    }

    _isCircularApp(app) {
        if (!app)
            return false;

        const appId = app.get_id();
        const iconSig = getAppIconSignature(app);
        if (appId && this._circularCache.has(appId)) {
            const cached = this._circularCache.get(appId);
            if (cached && cached.icon === iconSig)
                return cached.circular;
        }

        let circular = false;
        try {
            const pixbuf = this._loadAppIconPixbuf(app);
            if (pixbuf)
                circular = isPixbufCircular(pixbuf);
        } catch {
            circular = false;
        }

        if (appId) {
            this._circularCache.set(appId, { icon: iconSig, circular });
            this._circularCacheDirty = true;
            this._scheduleSaveCircularCache();
        }

        return circular;
    }

    applyTransparency() {
        if (!this._background || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(1, (100 - transparency) / 100));
        const rgb = this._isLightTheme() ? '247, 247, 247' : '26, 26, 26';
        const floating = this.isFloating();
        const borderRadius = floating ? '999px' : '10px 10px 0px 0px';
        const padding = floating ? '10px 10px' : '10px 12px';
        const margin = floating ? '0px 0px 10px 0px' : '0px';

        this._background.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)}); ` +
            `border-radius: ${borderRadius}; ` +
            `border: none; ` +
            `padding: ${padding}; ` +
            `margin: ${margin}; ` +
            `box-shadow: none;`
        );

        let blurEnabled = false;
        try {
            blurEnabled = this._settings.get_boolean('enable-panel-blur');
        } catch {
            blurEnabled = false;
        }
        applyPanelBlur(this._background, blurEnabled && alpha < 0.99, { radius: 22 });
    }

    _applyDividerSpacing() {
        if (!this._settings)
            return;

        const gap = Math.max(0, this._settings.get_int('icon-gap'));
        const leftDividerPad = Math.max(16, gap + 8);
        const separatorExtraMargin = Math.max(16 - gap, 8);

        if (this._appsDivider) {
            this._appsDivider.set_style(
                `margin-left: ${leftDividerPad}px; margin-right: ${leftDividerPad}px;`
            );
        }

        if (this._box) {
            for (const child of this._box.get_children()) {
                if (child.has_style_class_name?.('dash-separator')) {
                    child.set_style(
                        `margin-left: ${separatorExtraMargin}px; margin-right: ${separatorExtraMargin}px;`
                    );
                }
            }
        }
    }

    applyIconGap() {
        if (!this._settings)
            return;

        const gap = Math.max(0, this._settings.get_int('icon-gap'));
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const scaledGap = Math.round(gap * scaleFactor);

        if (this._box) {
            if (this._box instanceof St.BoxLayout)
                this._box.set_style(`spacing: ${gap}px;`);
            else if (this._box.layout_manager && 'spacing' in this._box.layout_manager)
                this._box.layout_manager.spacing = scaledGap;
            this._box.queue_relayout();
        }

        if (this._dashContainer) {
            if (this._dashContainer instanceof St.BoxLayout)
                this._dashContainer.set_style('spacing: 0px;');
            else if (this._dashContainer.layout_manager && 'spacing' in this._dashContainer.layout_manager)
                this._dashContainer.layout_manager.spacing = 0;
            this._dashContainer.queue_relayout();
        }

        this._applyDividerSpacing();

        this._adjustIconSize();
        this.queue_relayout();
        this._onLayoutChanged?.();
    }

    _styleBaseIcon(baseIcon, { isShowApps = false, isCircular = false } = {}) {
        if (!baseIcon)
            return;

        const targetSize = isShowApps
            ? SHOW_APPS_ICON_SIZE
            : (isCircular ? CIRCULAR_ICON_SIZE : ICON_SIZE);

        if (isShowApps) {
            baseIcon.remove_style_class_name('slateos-icon-circle');
            baseIcon.remove_style_class_name('slateos-circular-icon');
            if (!baseIcon.has_style_class_name('slateos-show-apps-pill'))
                baseIcon.add_style_class_name('slateos-show-apps-pill');
        } else if (isCircular) {
            baseIcon.remove_style_class_name('slateos-icon-circle');
            baseIcon.remove_style_class_name('slateos-show-apps-pill');
            if (!baseIcon.has_style_class_name('slateos-circular-icon'))
                baseIcon.add_style_class_name('slateos-circular-icon');
        } else {
            baseIcon.remove_style_class_name('slateos-circular-icon');
            baseIcon.remove_style_class_name('slateos-show-apps-pill');
            if (!baseIcon.has_style_class_name('slateos-icon-circle'))
                baseIcon.add_style_class_name('slateos-icon-circle');
        }

        if (baseIcon.iconSize !== targetSize)
            baseIcon.setIconSize(targetSize);

        baseIcon.set_pivot_point(0.5, 0.5);
        baseIcon.set({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
        });

        if (baseIcon.child) {
            baseIcon.child.set({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
        }

        if (baseIcon._iconBin) {
            baseIcon._iconBin.set({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
            });

            const iconActor = baseIcon._iconBin.child;
            if (iconActor) {
                if ('icon_size' in iconActor)
                    iconActor.icon_size = targetSize;

                iconActor.set({
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
            }
        }
    }

    _updateItemIndicator(appIcon) {
        const indicator = appIcon?._slateOSIndicator;
        const app = appIcon?.app;
        if (!indicator || !app)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        indicator.translation_y = 6 * scaleFactor;

        const isRunning = app.state !== Shell.AppState.STOPPED;
        const focusedApp = Shell.WindowTracker.get_default().focus_app;
        const isFocused = isRunning && focusedApp === app;

        indicator.visible = isRunning;

        if (isFocused) {
            indicator.remove_style_class_name('open');
            if (!indicator.has_style_class_name('focused'))
                indicator.add_style_class_name('focused');
        } else if (isRunning) {
            indicator.remove_style_class_name('focused');
            if (!indicator.has_style_class_name('open'))
                indicator.add_style_class_name('open');
        } else {
            indicator.remove_style_class_name('focused');
            indicator.remove_style_class_name('open');
        }
    }

    updateIndicators() {
        if (!this._box || !this._settings)
            return;

        for (const child of this._box.get_children())
            this._updateItemIndicator(child.child);
    }

    _attachClickSpring(button, getTarget) {
        if (!button || button._slateOSSpringAttached)
            return;

        button._slateOSSpringAttached = true;

        let isPressed = false;
        let pressTimeUs = 0;

        const springBack = (target, duration = 280) => {
            if (!target || !target.get_stage())
                return;

            target.remove_transition('scale-x');
            target.remove_transition('scale-y');
            target.set_pivot_point(0.5, 0.5);
            target.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        };

        const shrinkThenSpring = target => {
            if (!target || !target.get_stage())
                return;

            target.remove_transition('scale-x');
            target.remove_transition('scale-y');
            target.set_pivot_point(0.5, 0.5);
            target.ease({
                scale_x: 0.86,
                scale_y: 0.86,
                duration: 75,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => springBack(target, 280),
            });
        };

        button.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;

            const target = getTarget();
            if (!target || !target.get_stage())
                return Clutter.EVENT_PROPAGATE;

            isPressed = true;
            pressTimeUs = GLib.get_monotonic_time();

            target.remove_transition('scale-x');
            target.remove_transition('scale-y');
            target.set_pivot_point(0.5, 0.5);
            target.ease({
                scale_x: 0.86,
                scale_y: 0.86,
                duration: 90,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

            return Clutter.EVENT_PROPAGATE;
        });

        button.connect('button-release-event', (_actor, event) => {
            if (event.get_button() !== 1 || !isPressed)
                return Clutter.EVENT_PROPAGATE;

            isPressed = false;
            const target = getTarget();
            if (!target || !target.get_stage())
                return Clutter.EVENT_PROPAGATE;

            const elapsedMs = (GLib.get_monotonic_time() - pressTimeUs) / 1000;
            if (elapsedMs < 75)
                shrinkThenSpring(target);
            else
                springBack(target, 280);

            return Clutter.EVENT_PROPAGATE;
        });

        button.connect('leave-event', () => {
            if (!isPressed)
                return Clutter.EVENT_PROPAGATE;

            isPressed = false;
            const target = getTarget();
            springBack(target, 220);
            return Clutter.EVENT_PROPAGATE;
        });

        button.connect('clicked', () => {
            // Handles keyboard activation or clicks where button-press wasn't seen
            if (isPressed)
                return;

            const elapsedMs = (GLib.get_monotonic_time() - pressTimeUs) / 1000;
            if (elapsedMs < 150)
                return;

            shrinkThenSpring(getTarget());
        });
    }

    _attachWindowPreviewHover(item, appIcon) {
        if (!item || !appIcon || appIcon._slateOSPreviewWired)
            return;

        appIcon._slateOSPreviewWired = true;

        appIcon.connect('enter-event', () => {
            this._previewCallbacks?.onEnter?.(appIcon.app, item);
            return Clutter.EVENT_PROPAGATE;
        });

        appIcon.connect('leave-event', () => {
            this._previewCallbacks?.onLeave?.(item);
            return Clutter.EVENT_PROPAGATE;
        });

        appIcon.connect('button-press-event', () => {
            this._previewCallbacks?.onInteract?.();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _styleDashItem(item) {
        if (!item)
            return;

        if (item.label && !item.label.has_style_class_name('slateos-tooltip'))
            item.label.add_style_class_name('slateos-tooltip');

        const appIcon = item.child;
        if (!appIcon)
            return;

        if (isScrcpyApp(appIcon.app)) {
            item.show = () => {
                item.visible = false;
            };
            item.hideLabel?.();
            item.visible = false;
            return;
        }

        if (!appIcon.has_style_class_name('slateos-app-button'))
            appIcon.add_style_class_name('slateos-app-button');

        const isCircular = this._isCircularApp(appIcon.app);
        this._styleBaseIcon(appIcon.icon, { isShowApps: false, isCircular });
        this._attachClickSpring(appIcon, () => appIcon.icon);
        this._attachWindowPreviewHover(item, appIcon);

        if (appIcon._dot) {
            appIcon._dot.hide();
            appIcon._dot.opacity = 0;
        }

        const iconContainer = appIcon.child;
        if (iconContainer && !appIcon._slateOSIndicator) {
            const indicator = new St.Widget({
                style_class: 'slateos-indicator',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.END,
                x_expand: true,
                y_expand: true,
                reactive: false,
                visible: false,
            });
            iconContainer.add_child(indicator);
            appIcon._slateOSIndicator = indicator;
        }

        this._updateItemIndicator(appIcon);
    }

    _styleAllItems() {
        let hasVisibleApps = false;

        if (this._box) {
            const children = this._box.get_children();
            let separator = null;
            let visibleBeforeSep = 0;
            let visibleAfterSep = 0;

            for (const child of children) {
                if (child === this._dragPlaceholder)
                    continue;
                if (child.has_style_class_name?.('dash-separator')) {
                    separator = child;
                    continue;
                }

                this._styleDashItem(child);

                if (child.visible) {
                    hasVisibleApps = true;
                    if (separator)
                        visibleAfterSep++;
                    else
                        visibleBeforeSep++;
                }
            }

            if (separator)
                separator.visible = visibleBeforeSep > 0 && visibleAfterSep > 0;
        }

        if (this._showAppsIcon) {
            if (this._showAppsIcon.label &&
                !this._showAppsIcon.label.has_style_class_name('slateos-tooltip'))
                this._showAppsIcon.label.add_style_class_name('slateos-tooltip');

            if (this._showAppsIcon.toggleButton) {
                if (!this._showAppsIcon.toggleButton.has_style_class_name('slateos-app-button'))
                    this._showAppsIcon.toggleButton.add_style_class_name('slateos-app-button');

                this._attachClickSpring(
                    this._showAppsIcon.toggleButton,
                    () => this._googlePill ?? this._showAppsIcon?.icon ?? null
                );
            }

            if (!this._googlePill)
                this._styleBaseIcon(this._showAppsIcon.icon, { isShowApps: true, isCircular: false });
        }

        if (this._appsDivider)
            this._appsDivider.visible = hasVisibleApps;

        this._applyDividerSpacing();
    }

    _createAppItem(app) {
        this.iconSize = ICON_SIZE;
        const item = super._createAppItem(app);
        this._styleDashItem(item);

        const appIcon = item?.child;
        if (appIcon?._draggable) {
            appIcon._draggable.connect('drag-begin', () => {
                if (!this._settings || isScrcpyApp(appIcon.app))
                    return;
                this._draggedItem = item;
                appIcon.opacity = 0;
            });

            const restoreDraggedItem = () => {
                this._clearDragPlaceholder();
                this._draggedItem = null;
                if (!this._settings)
                    return;
                if (this._box) {
                    for (const child of this._box.get_children()) {
                        child.remove_transition('translation-x');
                        child.translation_x = 0;
                    }
                }
                if (!isScrcpyApp(appIcon.app)) {
                    appIcon.opacity = 255;
                    appIcon.visible = true;
                    item.visible = true;
                }
                this._queueRedisplay();
            };

            appIcon._draggable.connect('drag-end', restoreDraggedItem);
            appIcon._draggable.connect('drag-cancelled', restoreDraggedItem);
        }

        return item;
    }

    _getDragApp(source) {
        if (!source)
            return null;
        if (source.app)
            return source.app;
        if (source._delegate?.app)
            return source._delegate.app;
        return null;
    }

    _clearDragPlaceholder() {
        if (this._dragPlaceholder) {
            const parent = this._dragPlaceholder.get_parent();
            if (parent)
                parent.remove_child(this._dragPlaceholder);
            this._dragPlaceholder.destroy();
            this._dragPlaceholder = null;
        }
        this._dragPlaceholderPos = -1;
    }

    _animateShiftedSiblings(movedChildren, deltaX) {
        for (const child of movedChildren) {
            child.remove_transition('translation-x');
            child.translation_x = deltaX;
            child.ease({
                translation_x: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    handleDragOver(source, _actor, x, _y, _time) {
        if (!this._box || !this._settings)
            return DND.DragMotionResult.NO_DROP;

        const app = this._getDragApp(source);
        if (!app || app.is_window_backed() || isScrcpyApp(app))
            return DND.DragMotionResult.NO_DROP;

        if (!global.settings.is_writable('favorite-apps'))
            return DND.DragMotionResult.NO_DROP;

        const appId = app.get_id();
        const favorites = AppFavorites.getAppFavorites().getFavoriteMap();
        const srcIsFavorite = appId in favorites;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const gap = Math.max(0, this._settings.get_int('icon-gap'));
        const stepPx = (CIRCULAR_ICON_SIZE + gap) * scaleFactor;

        const children = this._box.get_children();
        const favChildren = [];
        let separatorChild = null;
        let draggedFavoriteItem = null;

        for (const child of children) {
            if (child === this._dragPlaceholder)
                continue;
            if (child.has_style_class_name?.('dash-separator')) {
                separatorChild = child;
                continue;
            }
            if (!child.visible)
                continue;

            const childApp = child.child?.app;
            if (childApp && (childApp.get_id() in favorites)) {
                favChildren.push(child);
                if (childApp.get_id() === appId)
                    draggedFavoriteItem = child;
            }
        }

        if (srcIsFavorite && draggedFavoriteItem) {
            // Live-reorder the actual invisible slot in _box so neighboring icons glide out of the way
            this._clearDragPlaceholder();

            const currentFavPos = favChildren.indexOf(draggedFavoriteItem);
            let targetFavPos = 0;

            for (let i = 0; i < favChildren.length; i++) {
                const slot = favChildren[i];
                const midX = slot.x + slot.width / 2;
                if (x > midX)
                    targetFavPos = i + 1;
                else
                    break;
            }

            if (targetFavPos > currentFavPos)
                targetFavPos--;

            targetFavPos = Math.max(0, Math.min(targetFavPos, favChildren.length - 1));

            if (targetFavPos !== currentFavPos) {
                const targetBoxIndex = children.indexOf(favChildren[targetFavPos]);
                const shifted = targetFavPos > currentFavPos
                    ? favChildren.slice(currentFavPos + 1, targetFavPos + 1)
                    : favChildren.slice(targetFavPos, currentFavPos);
                const deltaX = targetFavPos > currentFavPos ? stepPx : -stepPx;

                this._box.set_child_at_index(draggedFavoriteItem, targetBoxIndex);
                this._animateShiftedSiblings(shifted, deltaX);
            }

            this._dragPlaceholderPos = targetFavPos;
            return DND.DragMotionResult.MOVE_DROP;
        }

        // Dragging an unpinned app into favorites: open an invisible gap (no visible circle, zero height growth)
        let favPos = 0;
        for (const favChild of favChildren) {
            const midX = favChild.x + favChild.width / 2;
            if (x > midX)
                favPos++;
            else
                break;
        }

        if (!this._dragPlaceholder) {
            this._dragPlaceholder = new St.Widget({
                style_class: 'slateos-drag-spacer',
                width: Math.round(CIRCULAR_ICON_SIZE * scaleFactor),
                height: 1,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            });
            this._dragPlaceholderPos = -1;
        }

        if (this._dragPlaceholderPos !== favPos) {
            const prevPos = this._dragPlaceholderPos;
            this._dragPlaceholderPos = favPos;

            let insertIndex;
            if (favPos < favChildren.length)
                insertIndex = this._box.get_children().indexOf(favChildren[favPos]);
            else if (separatorChild)
                insertIndex = this._box.get_children().indexOf(separatorChild);
            else
                insertIndex = this._box.get_n_children();

            if (this._dragPlaceholder.get_parent() === this._box) {
                const currentIdx = this._box.get_children().indexOf(this._dragPlaceholder);
                if (currentIdx < insertIndex)
                    insertIndex--;
                insertIndex = Math.max(0, Math.min(insertIndex, this._box.get_n_children() - 1));
                this._box.set_child_at_index(this._dragPlaceholder, insertIndex);

                if (prevPos >= 0) {
                    const shifted = favPos > prevPos
                        ? favChildren.slice(prevPos, favPos)
                        : favChildren.slice(favPos, prevPos);
                    const deltaX = favPos > prevPos ? stepPx : -stepPx;
                    this._animateShiftedSiblings(shifted, deltaX);
                }
            } else {
                insertIndex = Math.max(0, Math.min(insertIndex, this._box.get_n_children()));
                this._box.insert_child_at_index(this._dragPlaceholder, insertIndex);
            }
        }

        return DND.DragMotionResult.COPY_DROP;
    }

    acceptDrop(source, _actor, _x, _y, _time) {
        if (!this._box || !this._settings) {
            this._clearDragPlaceholder();
            return false;
        }

        const app = this._getDragApp(source);
        if (!app || app.is_window_backed() || isScrcpyApp(app)) {
            this._clearDragPlaceholder();
            return false;
        }

        const appId = app.get_id();
        const appFavorites = AppFavorites.getAppFavorites();
        const favorites = appFavorites.getFavoriteMap();
        const srcIsFavorite = appId in favorites;

        let favPos = 0;
        const children = this._box.get_children();

        if (srcIsFavorite) {
            for (const child of children) {
                if (child === this._dragPlaceholder || !child.visible)
                    continue;
                if (child.has_style_class_name?.('dash-separator'))
                    continue;
                const childApp = child.child?.app;
                if (!childApp)
                    continue;
                const childId = childApp.get_id();
                if (childId === appId)
                    break;
                if (childId in favorites)
                    favPos++;
            }
        } else {
            const placeholderIdx = this._dragPlaceholder
                ? children.indexOf(this._dragPlaceholder)
                : -1;
            const limit = placeholderIdx >= 0 ? placeholderIdx : children.length;
            for (let i = 0; i < limit; i++) {
                const child = children[i];
                if (child === this._dragPlaceholder || !child.visible)
                    continue;
                if (child.has_style_class_name?.('dash-separator'))
                    continue;
                const childApp = child.child?.app;
                if (childApp && (childApp.get_id() in favorites))
                    favPos++;
            }
        }

        this._clearDragPlaceholder();
        this._draggedItem = null;

        if (source) {
            source.opacity = 255;
            source.visible = true;
            const srcParent = source.get_parent?.();
            if (srcParent)
                srcParent.visible = true;
        }

        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._settings)
                return GLib.SOURCE_REMOVE;

            if (srcIsFavorite)
                appFavorites.moveFavoriteToPos(appId, favPos);
            else
                appFavorites.addFavoriteAtPos(appId, favPos);

            this._queueRedisplay();
            return GLib.SOURCE_REMOVE;
        });

        return true;
    }

    _redisplay() {
        super._redisplay();
        if (!this._settings)
            return;
        this._adjustIconSize();
    }

    _adjustIconSize() {
        if (!this._settings)
            return;

        const changed = this.iconSize !== ICON_SIZE;
        this.iconSize = ICON_SIZE;

        if (this._box) {
            for (const child of this._box.get_children()) {
                if (child === this._dragPlaceholder)
                    continue;
                const appIcon = child.child;
                const icon = appIcon?.icon;
                if (!icon)
                    continue;

                const targetSize = this._isCircularApp(appIcon.app)
                    ? CIRCULAR_ICON_SIZE
                    : ICON_SIZE;
                if (icon.iconSize !== targetSize)
                    icon.setIconSize(targetSize);
            }
        }

        if (!this._googlePill &&
            this._showAppsIcon?.icon &&
            this._showAppsIcon.icon.iconSize !== SHOW_APPS_ICON_SIZE)
            this._showAppsIcon.icon.setIconSize(SHOW_APPS_ICON_SIZE);

        if (changed)
            this.emit('icon-size-changed');

        this._styleAllItems();
        this._onLayoutChanged?.();
    }
});
