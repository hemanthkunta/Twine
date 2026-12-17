// Installing Twine on the device.
//
// What the browser actually offers here is a *web app* install: the
// `beforeinstallprompt` event gives the page a prompt that adds the site to
// the home screen and runs it as a standalone app. There is no APK download
// and no native Android bundle behind this button — the service is named
// after what it does, not after a package format it does not deliver.

export class AppInstallerService {
  private static deferredPrompt: any = null;
  private static isInstalled = false;

  static init() {
    window.addEventListener('beforeinstallprompt', (e: any) => {
      e.preventDefault();
      this.deferredPrompt = e;
      console.log('📲 App install prompt ready.');
    });

    window.addEventListener('appinstalled', () => {
      this.isInstalled = true;
      this.deferredPrompt = null;
      console.log('🎉 Twine installed on this device.');
    });
  }

  /** Whether the browser has offered an install prompt we can still show. */
  static canInstall(): boolean {
    return !!this.deferredPrompt && !this.installed();
  }

  static installed(): boolean {
    return this.isInstalled || !!window.matchMedia?.('(display-mode: standalone)').matches;
  }

  static async promptInstall(): Promise<boolean> {
    if (this.deferredPrompt) {
      const prompt = this.deferredPrompt;
      this.deferredPrompt = null;
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      return outcome === 'accepted';
    } else {
      console.log('ℹ️ The install prompt is not available or the app is already installed.');
      return false;
    }
  }

  static triggerAutoDownloadOnRegister(_user: { display_name: string; username: string }) {
    // Only prompt PWA install if natively supported
    if (this.deferredPrompt) {
      setTimeout(() => {
        this.deferredPrompt?.prompt();
      }, 800);
    }
  }
}

AppInstallerService.init();
