import { MongoStore } from './MongoStore.js';
import { LocalJsonStore } from './LocalJsonStore.js';

/**
 * Selects and initializes the persistence driver:
 * - 'mongo': requires live MongoDB connection
 * - 'local': uses atomic persistent JSON store (ideal for zero-Docker Postman demos)
 * - 'auto': tries MongoDB briefly and falls back cleanly to LocalJsonStore if unavailable
 */
export const createDataStore = async ({ config, logger = null }) => {
  const driver = config.database.driver || 'auto';

  if (driver === 'local') {
    const local = new LocalJsonStore({
      dataFile: config.database.dataFile,
      logger,
    });
    await local.init();
    await logger?.info('Storage initialized using LocalJsonStore', {
      dataFile: config.database.dataFile,
    });
    return local;
  }

  const mongo = new MongoStore({ uri: config.database.uri, logger });
  try {
    await mongo.init();
    await logger?.info('Storage initialized using MongoStore', {
      uri: config.database.uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@'),
    });
    return mongo;
  } catch (err) {
    if (driver === 'mongo') {
      throw err;
    }
    await logger?.warn(
      'MongoDB unavailable in auto mode; falling back to persistent LocalJsonStore',
      { reason: err.message },
    );
    const local = new LocalJsonStore({
      dataFile: config.database.dataFile,
      logger,
    });
    await local.init();
    return local;
  }
};
