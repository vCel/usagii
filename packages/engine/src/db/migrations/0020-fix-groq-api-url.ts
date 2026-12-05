import type { Migration } from '../migrations';

/**
 * Migration v20: update built-in Groq endpoint from `/openai` + `/v1/models` to the real
 * OpenAI-compatible Groq base URL (`https://api.groq.com/openai/v1`) and `/openai/v1/models`.
 */
export const m0020FixGroqApiUrl: Migration = {
  version: 20,
  name: 'fix_groq_api_url',
  up(db) {
    db.query(
      `UPDATE provider_config
       SET base_url = 'https://api.groq.com/openai/v1',
           models_endpoint = '/openai/v1/models'
       WHERE provider_id = 'groq'
         AND base_url = 'https://api.groq.com/openai'`,
    ).run();
  },
  down(db) {
    db.query(
      `UPDATE provider_config
       SET base_url = 'https://api.groq.com/openai',
           models_endpoint = '/v1/models'
       WHERE provider_id = 'groq'
         AND base_url = 'https://api.groq.com/openai/v1'`,
    ).run();
  },
};
