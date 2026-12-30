/** Opens the first-login tour again (the profile menu and the portal's Guide button). */
export const openTour = () => window.dispatchEvent(new Event('mbm:tour'));
