"use client";

import { useEffect, useState } from "react";

/* Minimal toast surface replacing the product's sonner dependency (F-136). */

type ToastItem = { id: number; message: string; kind: "ok" | "error" };

let seq = 0;
let listeners: ((item: ToastItem) => void)[] = [];

function emit(message: string, kind: ToastItem["kind"]) {
  const item = { id: ++seq, message, kind };
  for (const listener of listeners) listener(item);
}

export const toast = {
  success: (message: string) => emit(message, "ok"),
  error: (message: string) => emit(message, "error"),
};

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const listener = (item: ToastItem) => {
      setItems((current) => [...current, item]);
      window.setTimeout(() => setItems((current) => current.filter((entry) => entry.id !== item.id)), 4000);
    };
    listeners = [...listeners, listener];
    return () => {
      listeners = listeners.filter((entry) => entry !== listener);
    };
  }, []);

  return (
    <div className="c-toasts" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={`c-toast${item.kind === "error" ? " c-toast--error" : ""}`}>
          {item.message}
        </div>
      ))}
    </div>
  );
}
