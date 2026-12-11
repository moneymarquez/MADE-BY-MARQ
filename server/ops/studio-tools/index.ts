import { registerAutomationToolRoutes } from './automation';
import { registerBackendToolRoutes } from './backend';
import { registerDesignToolRoutes } from './design';
import { registerMarketingToolRoutes } from './marketing';
import { registerSeoToolRoutes } from './seo';
import type { Db, Route } from './route';

export function registerStudioToolRoutes(route: Route, db: Db) {
  registerDesignToolRoutes(route, db);
  registerMarketingToolRoutes(route, db);
  registerSeoToolRoutes(route, db);
  registerBackendToolRoutes(route, db);
  registerAutomationToolRoutes(route, db);
}
