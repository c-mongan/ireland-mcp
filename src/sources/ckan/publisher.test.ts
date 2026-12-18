import { describe, expect, it } from "vitest";
import { callTool } from "../../../test/helpers/callTool.js";
import { fakeFetch } from "../../../test/helpers/fakeFetch.js";
import { dataGovIeModule } from "../data-gov-ie/index.js";

const id = "3013e785-7f9c-437c-8c3a-4a283f65c28a";
const args = { resource_id: id, q: "book", filters: { branch: "Central" }, limit: 1, offset: 1 };
const national = /^https:\/\/data\.gov\.ie\/api\/3\/action\/datastore_search\?/;
const metadata = (url: string) => url === "https://data.gov.ie/api/3/action/resource_show?id=" + id;
const missing = { match: national, status: 404 };
const body = (result: unknown) => JSON.stringify({ success: true, result });
const read = (fetch: ReturnType<typeof fakeFetch>) => callTool(dataGovIeModule, "datagov_query_datastore", args, fetch);

describe("national catalogue publisher routing", () => {
  it.each([["data.corkcity.ie", "Cork City Council"], ["data.smartdublin.ie", "Smart Dublin"]])("uses a constant %s endpoint when the national datastore lacks the resource", async (host, source) => {
    const fetch = fakeFetch([
      missing,
      { match: metadata, body: body({ id, datastore_active: true, url: `https://${host}/download/unused.csv` }) },
      { match: /datastore_search/, body: body({ resource_id: id, total: 3, records: [{ branch: "Central" }] }) }
    ]);
    const result = await read(fetch);
    expect(result.body).toMatchObject({ source, attribution: expect.stringContaining(source), truncated: true, data: { total: 3 } });
    expect(fetch.calls).toHaveLength(3);
    expect(fetch.calls[2]!.url).toBe(fetch.calls[0]!.url.replace("data.gov.ie", host));
    expect(result.body.url).toBe(fetch.calls[2]!.url);
  });

  it.each([
    { url: "https://unsupported.ie/dataset" }, { url: "https://data.corkcity.ie.example.com/" },
    { url: "blob:https://data.corkcity.ie/download" }, { url: "http://data.corkcity.ie/" }, { url: "https://user@data.corkcity.ie/" },
    { url: "https://data.corkcity.ie:8080/" }, { url: "no URL" },
    { datastore_active: false }, { id: "another" }
  ])("returns the original missing-resource error for unrecognised metadata %j", async (changes) => {
    const fetch = fakeFetch([missing, { match: metadata, body: body({ id, url: "https://data.corkcity.ie/", datastore_active: true, ...changes }) }]);
    expect((await read(fetch)).body.error).toMatchObject({code: "NOT_FOUND", message: "data.gov.ie has no matching resource."});
    expect(fetch.calls).toHaveLength(2);
  });

  it("preserves the original 404 if the metadata lookup fails", async () => {
    const fetch = fakeFetch([missing, {match: metadata, status: 403}]);
    expect((await read(fetch)).body.error.code).toBe("NOT_FOUND");
    expect(fetch.calls).toHaveLength(2);
  });

  it("never tries another host for request errors", async () => {
    const fetch = fakeFetch([{match: national, status: 400}]);
    expect((await read(fetch)).body.error.code).toBe("BAD_ARGS");
    expect(fetch.calls).toHaveLength(1);
  });

  it("rejects a response for another resource", async () => {
    const fetch = fakeFetch([missing, { match: metadata, body: body({ id, datastore_active: true, url: "https://data.corkcity.ie/" }) },
      { match: /datastore_search/, body: body({ resource_id: "other", records: [] }) }]);
    expect((await read(fetch)).body.error.code).toBe("UPSTREAM_DOWN");
  });
});

it("normalises uppercase UUIDs before the national lookup and publisher check", async () => {
  const fetch = fakeFetch([missing,
    { match: metadata, body: body({ id, datastore_active: true, url: "https://data.corkcity.ie/library.csv" }) },
    { match: /datastore_search/, body: body({ resource_id: id, total: 1, records: [{ branch: "North" }] }) }
  ]);
  const result = await callTool(dataGovIeModule, "datagov_query_datastore", { resource_id: id.toUpperCase() }, fetch);
  expect(result.body.data?.records).toEqual([{ branch: "North" }]);
  expect(fetch.calls[0]!.url).toContain(id);
});
