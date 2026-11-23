
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

const resolver = new Resolver();

const PROJECT_KEY = 'DIST';
const ADDRESS_FIELD_ID = 'customfield_10211';
const GEOCODING_BATCH_SIZE = 5;

function extractAddressText(value) {
  if (!value) return '';

  if (typeof value === 'string') {
    return value.trim();
  }

  if (typeof value === 'object') {
    if (typeof value.value === 'string') {
      return value.value.trim();
    }

    if (typeof value.text === 'string') {
      return value.text.trim();
    }

    if (Array.isArray(value.content)) {
      return value.content
        .map((item) => extractAddressText(item))
        .filter(Boolean)
        .join(' ')
        .trim();
    }
  }

  return '';
}

async function getJiraTickets() {
  const jql = `project = ${PROJECT_KEY} AND ${ADDRESS_FIELD_ID} IS NOT EMPTY ORDER BY created DESC`;

  const response = await api.asApp().requestJira(
    route`/rest/api/3/search/jql`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jql,
        maxResults: 100,
        fields: [
          'summary',
          'priority',
          'status',
          'resolution',
          'created',
          'duedate',
          ADDRESS_FIELD_ID
        ]
      })
    }
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Jira API returned ${response.status}: ${errorBody}`);
  }

  const data = await response.json();

  return (data.issues || []).map((issue) => {
    const fields = issue.fields || {};

    return {
      id: issue.id,
      key: issue.key,
      summary: fields.summary || 'No summary',
      address: extractAddressText(fields[ADDRESS_FIELD_ID]),
      priority: fields.priority?.name || 'Unassigned',
      status: fields.status?.name || 'Unknown',
      resolution: fields.resolution?.name || null,
      isResolved: Boolean(fields.resolution),
      created: fields.created || null,
      dueDate: fields.duedate || null
    };
  });
}

// Read previously saved coordinates from Forge KVS.
async function getSavedLocation(issueKey, address) {
  const saved = await kvs.get(`geo:${issueKey}`);

  if (!saved || saved.address !== address) {
    return null;
  }

  return saved;
}

// Convert a customer address into coordinates using Geoapify.
async function geocodeAddress(address) {
  const apiKey = process.env.GEOAPIFY_API_KEY;

  if (!apiKey) {
    throw new Error(
      'GEOAPIFY_API_KEY is missing. Check your Forge environment variables.'
    );
  }

  const url = new URL(
    'https://api.geoapify.com/v1/geocode/search'
  );

  url.searchParams.set('text', address);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  url.searchParams.set('lang', 'en');
  url.searchParams.set('apiKey', apiKey);

  const response = await api.fetch(url.toString());

  if (!response.ok) {
    const errorBody = await response.text();

    throw new Error(
      `Geoapify returned ${response.status}: ${errorBody}`
    );
  }

  const data = await response.json();
  const result = data.results?.[0];

  if (
    !result ||
    !Number.isFinite(Number(result.lat)) ||
    !Number.isFinite(Number(result.lon))
  ) {
    return null;
  }

  return {
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    formattedAddress: result.formatted || address,
    confidence: result.rank?.confidence ?? null
  };
}

// Retrieve tickets and attach their saved coordinates.
resolver.define('getProjectTickets', async () => {
  try {
    const jiraTickets = await getJiraTickets();
    const tickets = [];

    for (const ticket of jiraTickets) {
      const saved = await getSavedLocation(
        ticket.key,
        ticket.address
      );

      tickets.push({
        ...ticket,
        latitude: saved?.latitude ?? null,
        longitude: saved?.longitude ?? null,
        formattedAddress: saved?.formattedAddress ?? null,
        locationStatus:
          saved?.status === 'no_match'
            ? 'Address not found'
            : saved?.latitude != null &&
                saved?.longitude != null
              ? 'Geocoded'
              : 'Waiting for geocoding'
      });
    }

    return {
      success: true,
      project: PROJECT_KEY,
      count: tickets.length,
      tickets
    };

  } catch (error) {
    console.error('Error retrieving Jira tickets:', error);

    return {
      success: false,
      message: error.message || 'Could not retrieve Jira tickets.',
      tickets: []
    };
  }
});

// Geocode up to five new or changed addresses per run.
resolver.define('geocodePendingTickets', async () => {
  try {
    if (!process.env.GEOAPIFY_API_KEY) {
      throw new Error('GEOAPIFY_API_KEY is not configured.');
    }

    const tickets = await getJiraTickets();
    const pendingTickets = [];

    for (const ticket of tickets) {
      if (!ticket.address) continue;

      const saved = await getSavedLocation(
        ticket.key,
        ticket.address
      );

      const alreadyProcessed =
        saved &&
        (
          (
            Number.isFinite(saved.latitude) &&
            Number.isFinite(saved.longitude)
          ) ||
          saved.status === 'no_match'
        );

      if (!alreadyProcessed) {
        pendingTickets.push(ticket);
      }
    }

    const batch = pendingTickets.slice(
      0,
      GEOCODING_BATCH_SIZE
    );

    const results = [];

    for (const ticket of batch) {
      try {
        const location = await geocodeAddress(ticket.address);

        if (!location) {
          await kvs.set(`geo:${ticket.key}`, {
            address: ticket.address,
            status: 'no_match',
            updatedAt: new Date().toISOString()
          });

          results.push({
            issueKey: ticket.key,
            success: false,
            message: 'No matching address found.'
          });

          continue;
        }

        await kvs.set(`geo:${ticket.key}`, {
          address: ticket.address,
          status: 'geocoded',
          latitude: location.latitude,
          longitude: location.longitude,
          formattedAddress: location.formattedAddress,
          confidence: location.confidence,
          updatedAt: new Date().toISOString()
        });

        results.push({
          issueKey: ticket.key,
          success: true,
          latitude: location.latitude,
          longitude: location.longitude
        });

      } catch (error) {
        console.error(
          `Geocoding failed for ${ticket.key}:`,
          error
        );

        results.push({
          issueKey: ticket.key,
          success: false,
          message: error.message
        });
      }
    }

    return {
      success: true,
      processed: batch.length,
      remaining: Math.max(
        0,
        pendingTickets.length - batch.length
      ),
      results
    };

  } catch (error) {
    console.error('Geocoding process failed:', error);

    return {
      success: false,
      message: error.message || 'Geocoding failed.',
      processed: 0,
      remaining: 0,
      results: []
    };
  }
});

export const handler = resolver.getDefinitions();
