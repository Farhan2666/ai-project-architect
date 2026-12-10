"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApiKeyStore } from "@/store/api-key";
import { PROVIDER_LIST, type AIProvider } from "@/lib/provider-registry";
import { Key, Eye, EyeOff, ExternalLink, Sparkles, Lock } from "lucide-react";

type FormState = { error: string } | null;

async function submitAction(prev: FormState, formData: FormData): Promise<FormState> {
  const provider = formData.get("provider") as AIProvider;
  const apiKey = (formData.get("apiKey") as string)?.trim();
  const baseURL = (formData.get("baseURL") as string)?.trim();
  const model = (formData.get("model") as string)?.trim();
  const pin = (formData.get("pin") as string) || "";

  if (pin.length < 8) return { error: "Kata sandi minimal 8 karakter." };
  if (!apiKey) {
    return { error: "API Key tidak boleh kosong" };
  }

  const info = PROVIDER_LIST.find((p) => p.id === provider) || PROVIDER_LIST[0];
  if (info.keyPattern && !info.keyPattern.test(apiKey)) {
    return { error: `Format tidak valid. Key ${info.label} biasanya dimulai dengan "${info.keyFormat}"` };
  }
  if (provider === "custom" && (!baseURL || baseURL === "https://")) {
    return { error: "Base URL wajib diisi untuk provider Custom" };
  }
  if (!model) {
    return { error: "Nama model tidak boleh kosong" };
  }

  try {
    await useApiKeyStore.getState().saveKey(pin, provider, apiKey, baseURL, model);
    return null;
  } catch {
    return { error: "Gagal menyimpan key" };
  }
}

export default function ByokModal() {
  const { provider, apiKey, baseURL, model, isModalOpen, setProvider, setApiKey, setBaseURL, setModel, closeModal } = useApiKeyStore();
  const [showKey, setShowKey] = useState(false);
  const [pin, setPin] = useState("");
  const [unlockPin, setUnlockPin] = useState("");
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [legacyKey, setLegacyKey] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [localError, setLocalError] = useState("");
  const formRef = useRef<HTMLFormElement>(null);

  const KNOWN_PROVIDERS = PROVIDER_LIST.filter((p) => p.id !== "custom");

  const currentProvider = useMemo(
    () => PROVIDER_LIST.find((p) => p.id === provider) || PROVIDER_LIST[0],
    [provider]
  );

  const hasNoKey = !apiKey.trim() && isModalOpen;
  const locked = hasSavedKey && !apiKey.trim();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = localStorage.getItem("ai-project-architect-api-key-enc");
    queueMicrotask(() => {
      setHasSavedKey(!!saved);
      setLegacyKey(!!saved && !saved.startsWith("v2:"));
    });
    if (saved && !saved.startsWith("v2:")) {
      // Previous versions used a blank PIN. Permit one-time unlock so the user
      // can replace it with a password-protected key in Settings.
      useApiKeyStore.getState().loadKey("").then((ok) => {
        if (ok) { setHasSavedKey(false); useApiKeyStore.getState().openModal(); }
      });
    }
  }, []);

  return (
    <Dialog
      open={isModalOpen}
      onOpenChange={(open) => {
        if (!open && !hasNoKey && apiKey.trim()) {
          closeModal();
        }
      }}
    >
      <DialogContent className="sm:max-w-md max-sm:top-[max(0.75rem,env(safe-area-inset-top))] max-sm:translate-y-0 max-sm:max-h-[calc(100dvh-1.5rem)] max-sm:overflow-y-auto max-sm:overscroll-contain max-sm:pb-[max(1rem,env(safe-area-inset-bottom))] max-sm:[-webkit-overflow-scrolling:touch]">
        <DialogHeader className="max-sm:sticky max-sm:top-0 max-sm:z-10 max-sm:-mx-1 max-sm:bg-popover max-sm:px-1 max-sm:pb-3">
          <DialogTitle className="flex items-center gap-2">
            <Key className="w-5 h-5" />
            Setup API Key
          </DialogTitle>
          <DialogDescription>
            {locked ? "Buka API Key tersimpan dengan kata sandimu." : "Hubungkan provider. API Key disimpan terenkripsi di perangkat ini."}
          </DialogDescription>
        </DialogHeader>

        {locked && (
          <form className="space-y-3 border-b border-border pb-5 mb-4" onSubmit={async (event) => {
            event.preventDefault();
            setIsUnlocking(true);
            const ok = await useApiKeyStore.getState().loadKey(unlockPin);
            setIsUnlocking(false);
            if (!ok) setLocalError("Kata sandi tidak cocok.");
            else { setLocalError(""); setUnlockPin(""); }
          }}>
            <label htmlFor="unlock-pin" className="text-sm font-medium">Kata sandi penyimpanan</label>
            <Input id="unlock-pin" type="password" autoComplete="current-password" value={unlockPin} onChange={(event) => setUnlockPin(event.target.value)} placeholder="Kata sandi API Key" />
            <Button type="submit" disabled={isUnlocking || !unlockPin} className="w-full max-sm:min-h-11">{isUnlocking ? "Membuka..." : "Buka API Key"}</Button>
            <button type="button" onClick={() => { if (confirm("Ganti API Key lama? Kunci yang tersimpan akan dihapus.")) { useApiKeyStore.getState().clearKey(); setHasSavedKey(false); setLocalError(""); } }} className="text-xs text-muted-foreground underline underline-offset-4">Lupa kata sandi? Ganti API Key</button>
            {localError && <p className="text-xs text-red-400" role="alert">{localError}</p>}
          </form>
        )}
        {!locked && <form
          ref={formRef}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const fd = new FormData(form);
            const result = await submitAction(null, fd);
            if (result?.error) setLocalError(result.error);
            else { setLocalError(""); setPin(""); setHasSavedKey(false); setLegacyKey(false); }
          }}
          className="space-y-4 max-sm:pb-2"
        >
          {legacyKey && <div className="rounded-md border border-amber-600/40 bg-amber-950/30 p-3 text-xs text-amber-100" role="status">API Key lama telah dibuka. Simpan ulang dengan kata sandi baru agar perlindungan aktif.</div>}
          <input type="hidden" name="provider" value={provider} />
          <input type="hidden" name="baseURL" value={baseURL} />
          <input type="hidden" name="model" value={model} />

          <div>
            <label className="text-sm font-medium mb-1.5 block">Penyedia AI</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {KNOWN_PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setProvider(p.id as AIProvider)}
                  className={`px-2 py-2 rounded-lg text-xs font-medium border transition-all ${
                    provider === p.id
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:border-primary/50"
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setProvider("custom")}
                className={`px-2 py-2 rounded-lg text-xs font-medium border transition-all ${
                  provider === "custom"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:border-primary/50"
                }`}
              >
                Custom
              </button>
            </div>
          </div>

          <div>
            <label className="text-sm font-medium mb-1.5 block">API Key</label>
            <div className="relative">
              <Input
                type={showKey ? "text" : "password"}
                name="apiKey"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={currentProvider.keyFormat}
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {localError && <p className="text-xs text-destructive mt-1">{localError}</p>}
          </div>

          <div>
            <label className="text-sm font-medium mb-1.5 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              Model
            </label>
            <Input
              type="text"
              name="model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={currentProvider.defaultModel || "custom-model-name"}
              className="font-mono text-xs"
            />
            {currentProvider.models.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {currentProvider.models.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModel(m)}
                    className={`text-[10px] px-2 py-1 rounded-md border transition-all ${
                      model === m
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:border-primary/50"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="text-sm font-medium mb-1.5 block">
              Base URL <span className="text-[10px] text-muted-foreground font-normal">(opsional)</span>
            </label>
            <Input
              type="text"
              name="baseURL"
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
              placeholder={currentProvider.baseURL || "https://api.openai.com/v1"}
              className="font-mono text-xs"
            />
          </div>

          <div className="flex items-center gap-2">
            {currentProvider.docsURL && (
              <a
                href={currentProvider.docsURL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                Dapatkan API Key {currentProvider.label}
              </a>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="key-pin" className="text-sm font-medium">Kata sandi penyimpanan</label>
            <Input id="key-pin" type="password" name="pin" autoComplete="new-password" minLength={8} required value={pin} onChange={(event) => setPin(event.target.value)} placeholder="Minimal 8 karakter" />
            <p className="text-[11px] text-muted-foreground">Diperlukan setiap kali membuka kembali aplikasi. Jangan gunakan kata sandi yang mudah ditebak.</p>
          </div>
          <Button type="submit" className="w-full max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:min-h-11 max-sm:shadow-[0_0_0_10px_var(--popover)]">
            <Lock className="w-4 h-4" />
            Simpan API Key
          </Button>

          <p className="text-[10px] text-muted-foreground text-center">
            Key dikirim langsung ke provider AI via header, tidak disimpan di server.
          </p>
        </form>}
      </DialogContent>
    </Dialog>
  );
}
