import "dotenv/config";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// config
const CT_GRAPHQL =
  process.env.CT_GRAPHQL_ENDPOINT ?? "https://api.coursetable.com/ferry/v1/graphql";

const USE_MOCK_DATA =
  (process.env.USE_MOCK_DATA ?? "false").toLowerCase() === "true";

const CT_AUTH = process.env.CT_AUTH_COOKIE ?? ""; 

// helper functions
function toNumber(x: any): number | null {
  if (x === null || x === undefined) return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

// convert "MWF" / "TTh" → ["M","W","F"] / ["T","Th"]
function expandDaysBitmask(mask?: number | null): string[] {
  if (mask == null || !Number.isFinite(mask)) return [];
  const days: {bit:number; token:string}[] = [
    { bit: 1, token: "M"  },
    { bit: 2, token: "T"  },
    { bit: 4, token: "W"  },
    { bit: 8, token: "Th" },
    { bit:16, token: "F"  },
    { bit:32, token: "Sa" },
    { bit:64, token: "Su" },
  ];
  const out: string[] = [];
  for (const d of days) if ((mask & d.bit) === d.bit) out.push(d.token);
  return out;
}


// convert "13:00:00" → 780
function toMinutes(t?: string | null): number | null {
  if (!t) return null;
  // accept "9:00", "09:00", or "09:00:00"
  const parts = t.split(":").map(Number);
  if (parts.length < 2 || parts.some((n) => Number.isNaN(n))) return null;
  const [h, m] = parts;
  return h * 60 + m;
}


function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": "coursetable-mcp/0.1 (+https://example.edu)",
    origin: "https://www.coursetable.com",
    referer: "https://www.coursetable.com/graphiql",
  };
  if (CT_AUTH) headers.cookie = CT_AUTH.replace(/^"|"$/g, "");
  return headers;
}

// mock data (used for testing)
const mockSeasons = ["202503", "202502", "202501", "202403", "202402", "202401"];

const mockCourses = [
  {
    id: 1001,
    title: "Introduction to Computer Science",
    credits: 1.0,
    instructors: ["John Smith"],
    listings: [{ crn: 12345, code: "CPSC 100", section: "01" }],
    meetings: [
      {
        days: ["M", "W", "F"],
        startMinutes: 540,
        endMinutes: 630,
        building: "AKW",
        room: "200",
      },
    ],
  },
  {
    id: 1002,
    title: "Data Structures and Programming Techniques",
    credits: 1.0,
    instructors: ["Jane Doe"],
    listings: [{ crn: 12346, code: "CPSC 201", section: "01" }],
    meetings: [
      {
        days: ["T", "Th"],
        startMinutes: 720,
        endMinutes: 840,
        building: "WLH",
        room: "201",
      },
    ],
  },
  {
    id: 1003,
    title: "Calculus of Functions of One Variable I",
    credits: 1.0,
    instructors: ["Bob Johnson"],
    listings: [{ crn: 12347, code: "MATH 112", section: "01" }],
    meetings: [
      {
        days: ["M", "W", "F"],
        startMinutes: 780,
        endMinutes: 870,
        building: "LOM",
        room: "214",
      },
    ],
  },
];

// Coursetable MCP Server
const mcp = new McpServer({ name: "coursetable", version: "0.2.0" });

// Health Check tool
mcp.registerTool(
  "ct_health",
  { description: "Ping CourseTable GraphQL with a tiny query to verify connectivity." },
  async () => {
    if (USE_MOCK_DATA) {
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, mock: true }) }],
      } as any;
    }
    const query = `query { courses(limit: 1) { title season_code } }`;
    const headers = buildHeaders();
    let res: any;
    try {
      res = await fetch(CT_GRAPHQL, {
        method: "POST",
        headers,
        body: JSON.stringify({ query }),
      });
    } catch (err: any) {
      return { error: `Network error: ${String(err).slice(0, 800)}` };
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { error: `HTTP ${res.status} — ${body.slice(0, 800)}` };
    }
    const json = await res.json().catch(() => ({}));
    return { content: [{ type: "text", text: JSON.stringify(json).slice(0, 2000) }] } as any;
  }
);

// List Seasons Tool
mcp.registerTool(
  "list_seasons",
  { description: "List distinct season codes (descending)." },
  async () => {
    if (USE_MOCK_DATA) {
      return { content: [{ type: "text", text: JSON.stringify({ seasons: mockSeasons }) }] } as any;
    }

    const query = `
      query DistinctSeasons {
        courses(limit: 200, order_by: { season_code: desc }) {
          season_code
        }
      }`;

    const headers = buildHeaders();
    let res: any;
    try {
      res = await fetch(CT_GRAPHQL, {
        method: "POST",
        headers,
        body: JSON.stringify({ query }),
      });
    } catch (err: any) {
      return { error: `Network error: ${String(err).slice(0, 800)}` };
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { error: `HTTP ${res.status} — ${body.slice(0, 800)}` };
    }
    const json: any = await res.json().catch(() => ({}));
    if (json.errors) return { error: JSON.stringify(json.errors).slice(0, 800) };

    const rows: any[] = json?.data?.courses ?? [];
    const seasons = [...new Set(rows.map((r) => r?.season_code).filter((s) => typeof s === "string"))];
    return { content: [{ type: "text", text: JSON.stringify({ seasons }) }] } as any;
  }
);


// Search Courses Tool
const SearchSchema = z.object({
  season: z.string(),
  deptPrefix: z.string().optional(),
  titleLike: z.string().optional(),
  instructorLike: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).optional(),
});
type SearchInput = z.infer<typeof SearchSchema>;

mcp.registerTool(
  "search_courses",
  {
    description:
      "Search CourseTable for a season (and optional dept/title/instructor filters). Returns normalized course objects.",
    inputSchema: SearchSchema.shape,
  },
  async (raw) => {
    const input = SearchSchema.parse(raw);
    
    if (USE_MOCK_DATA) {
      let filtered = mockCourses.slice();

      if (input.deptPrefix && input.deptPrefix !== "%") {
        const prefix = input.deptPrefix.replace(/%/g, "").toUpperCase();
        filtered = filtered.filter((c) =>
          c.listings.some((l) => l.code.toUpperCase().includes(prefix))
        );
      }
      if (input.titleLike && input.titleLike !== "%") {
        const t = input.titleLike.replace(/%/g, "").toLowerCase();
        filtered = filtered.filter((c) => c.title.toLowerCase().includes(t));
      }
      if (input.instructorLike && input.instructorLike !== "%") {
        const i = input.instructorLike.replace(/%/g, "").toLowerCase();
        filtered = filtered.filter((c) =>
          c.instructors.some((n) => n.toLowerCase().includes(i))
        );
      }
      const limit = input.limit ?? 200;
      const offset = input.offset ?? 0;
      const page = { limit, offset, total: filtered.length };
      const pageSlice = filtered.slice(offset, offset + limit);
      return {
        content: [{ type: "text", text: JSON.stringify({ courses: pageSlice, page }) }],
      } as any;
    }

    const where: any = { season_code: { _eq: input.season } };
    const and: any[] = [];
    if (input.deptPrefix && input.deptPrefix !== "%") {
      and.push({ listings: { course_code: { _ilike: input.deptPrefix } } });
    }
    if (input.titleLike && input.titleLike !== "%") {
      and.push({ title: { _ilike: input.titleLike } });
    }
    if (input.instructorLike && input.instructorLike !== "%") {
      and.push({ course_professors: { professor: { name: { _ilike: input.instructorLike } } } });
    }
    if (and.length) where._and = and;

    const query = `
      query Courses($where: courses_bool_exp!, $limit: Int, $offset: Int) {
        courses(where: $where, limit: $limit, offset: $offset, order_by: { title: asc }) {
          title
          credits
          season_code
          listings { crn course_code section }
          course_professors { professor { name } }
          course_meetings {
            days_of_week start_time end_time
            location { room building { code } }
          }
        }
      }`;
    const variables = {
      where, // using the object built
      limit: input.limit ?? 200,
      offset: input.offset ?? 0,
    };


    const headers = buildHeaders();
    let res: any;
    try {
      res = await fetch(CT_GRAPHQL, {
        method: "POST",
        headers,
        body: JSON.stringify({ query, variables }),
      });
    } catch (err: any) {
      return { error: `Network error: ${String(err).slice(0, 800)}` };
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { error: `HTTP ${res.status} — ${body.slice(0, 800)}` };
    }
    const json: any = await res.json().catch(() => ({}));
    if (json.errors) return { error: JSON.stringify(json.errors).slice(0, 800) };

    const courses: any[] = Array.isArray(json?.data?.courses) ? json.data.courses : [];
    const normalized = courses.map((c:any) => {
      const firstCrn = c.listings?.[0]?.crn ?? null;
      const syntheticId =
        firstCrn ??
        `${c.title}-${c.season_code}-${(c.listings||[])
          .map((l:any)=>`${l.course_code}:${l.section}`)
          .join("|")}`;
    
      return {
        id: syntheticId,
        title: c.title,
        credits: toNumber(c.credits),   // may be null
        season: c.season_code,
        instructors: (c.course_professors ?? [])
          .map((cp:any)=>cp?.professor?.name)
          .filter(Boolean),
        listings: (c.listings ?? []).map((l:any) => ({
          crn: l.crn, code: l.course_code, section: l.section,
        })),
        meetings: (c.course_meetings ?? []).map((m:any) => ({
          days: expandDaysBitmask(m?.days_of_week),
          startMinutes: toMinutes(m?.start_time),
          endMinutes: toMinutes(m?.end_time),
          building: m?.location?.building?.code ?? null,
          room: m?.location?.room ?? null,
        })),
      };
    });    

    const page = { limit: variables.limit, offset: variables.offset };
    return {
      content: [{ type: "text", text: JSON.stringify({ courses: normalized, page }) }],
    } as any;
  }
);

// Get Course by CRN Tool
const GetByCrnArgs = z.object({
  crn: z.number().int(),
  season: z.string(),
});
type GetByCrnInput = z.infer<typeof GetByCrnArgs>;

mcp.registerTool(
  "get_course_by_crn",
  {
    description: "Fetch a single course by CRN and season.",
    inputSchema: GetByCrnArgs.shape,
  },
  async (input: GetByCrnInput) => {
    if (USE_MOCK_DATA) {
      const course = mockCourses.find(c => c.listings.some(l => l.crn === input.crn));
      if (!course) return { error: "Course not found" };
      return { content: [{ type: "text", text: JSON.stringify({ course }) }] } as any;
    }

    const query = `
      query OneByCrn($season: String!, $crn: Int!) {
        courses(
          where: {
            season_code: { _eq: $season }
            listings: { crn: { _eq: $crn } }
          }
          limit: 1
        ) {
          title
          credits
          season_code
          course_professors { professor { name } }
          listings { crn course_code section }
          course_meetings {
            days_of_week start_time end_time
            location { room building { code } }
          }
        }
      }`;
    const variables = { season: input.season, crn: input.crn };

    const res = await fetch(CT_GRAPHQL, {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) return { error: `HTTP ${res.status} — ${(await res.text()).slice(0,800)}` };

    const json: any = await res.json();
    if (json.errors) return { error: JSON.stringify(json.errors).slice(0,800) };

    const c = json?.data?.courses?.[0];
    if (!c) return { error: "Course not found" };

    const normalized = {
      id: c.listings?.[0]?.crn ?? `${c.title}-${c.season_code}`,
      title: c.title,
      credits: toNumber(c.credits),
      season: c.season_code,
      instructors: (c.course_professors ?? [])
        .map((cp:any) => cp?.professor?.name)
        .filter(Boolean),
      listings: (c.listings ?? []).map((l:any) => ({
        crn: l.crn, code: l.course_code, section: l.section,
      })),
      meetings: (c.course_meetings ?? []).map((m:any) => ({
        days: expandDaysBitmask(m?.days_of_week),
        startMinutes: toMinutes(m?.start_time),
        endMinutes: toMinutes(m?.end_time),
        building: m?.location?.building?.code ?? null,
        room: m?.location?.room ?? null,
      })),
    };
    return { content: [{ type: "text", text: JSON.stringify({ course: normalized }) }] } as any;
  }
);

// start the MCP server
const transport = new StdioServerTransport();
mcp
  .connect(transport)
  .then(() => {
    // Send startup messages to stderr to avoid interfering with MCP protocol on stdout
    console.error(`[coursetable-mcp] stdio server started`);
    console.error(`GraphQL endpoint: ${CT_GRAPHQL}`);
    console.error(`Mock mode: ${USE_MOCK_DATA}`);
  })
  .catch((err) => {
    console.error("Failed to start MCP server", err);
    process.exit(1);
  });
