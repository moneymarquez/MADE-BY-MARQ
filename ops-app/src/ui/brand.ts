import { createContext, type ReactNode } from 'react';

/** The brand shown on the sign-in pages. The ops app provides its wordmark;
 *  the client portal leaves it unset and keeps the text brand, so its
 *  sign-in page is unchanged. */
export const AuthBrand = createContext<ReactNode>(null);
