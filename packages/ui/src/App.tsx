import { usePlatform } from './context/PlatformContext.js';

export function App() {
  const { capabilities } = usePlatform();

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center shadow-xl">
        <h1 className="text-2xl font-semibold tracking-tight text-white">Everywhere Auth</h1>
        <p className="mt-3 inline-flex items-center rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-xs font-medium text-slate-300">
          Standalone Vault · Platform: {capabilities.platform}
        </p>
      </div>
    </main>
  );
}
