import { systemPreferences } from 'electron';

export function isBiometricsAvailable(): boolean {
  if (process.platform !== 'darwin' || typeof systemPreferences.canPromptTouchID !== 'function') {
    return false;
  }
  try {
    return systemPreferences.canPromptTouchID();
  } catch {
    return false;
  }
}

export async function authenticateWithBiometrics(reason: string): Promise<boolean> {
  if (!isBiometricsAvailable()) {
    return false;
  }
  try {
    await systemPreferences.promptTouchID(reason);
    return true;
  } catch {
    return false;
  }
}
