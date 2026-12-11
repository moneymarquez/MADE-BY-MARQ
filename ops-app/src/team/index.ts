// Team (§13) public surface. The app shell mounts TeamSection at /app/team;
// SalesHome is for the Home owner to mount for sales reps; MyOnboarding is
// for the "Waiting for owner review" gate so a new person can finish
// onboarding before their account is active.
export { TeamSection } from './TeamSection';
export { SalesHome } from './SalesHome';
export { MyOnboarding, Welcome } from './Onboarding';
export { Switch } from './ui';
export { DialingPermissions } from './Permissions';
