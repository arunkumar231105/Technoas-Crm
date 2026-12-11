// Extended view ka sanjha switch (owner, 20 Nov 2026). ExtendedPanel apne andar
// <XvContext.Provider value={true}> lagata hai; andar ke forms `useXv()` se jaante hain
// ke unhein owner ke mockup wali shakl dikhani hai. Bahar (normal layout) sab waisa hi.
import { createContext, useContext } from 'react'
export const XvContext = createContext(false)
export const useXv = () => useContext(XvContext)
