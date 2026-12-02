'use client';
// The photo of the variant picked in the buy box, for the gallery beside it (they're apart on the page).
import { createContext, useContext, useState, type ReactNode } from 'react';

const Ctx = createContext<{ image: string | null; setImage: (url: string | null) => void }>({ image: null, setImage: () => {} });

export function VariantImageProvider({ children }: { children: ReactNode }) {
  const [image, setImage] = useState<string | null>(null);
  return <Ctx.Provider value={{ image, setImage }}>{children}</Ctx.Provider>;
}
export const useVariantImage = () => useContext(Ctx);
