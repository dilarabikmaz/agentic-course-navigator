// integration with CourseTable and Optimizer MCP servers
const path = require("path");

let Client, StdioClientTransport;

// MCP Integration class that connects to CourseTable and Optimizer MCP servers
class MCPIntegration {
  constructor() {
    this.coursetableClient = null;
    this.optimizerClient = null;
    this.coursetableTransport = null;
    this.optimizerTransport = null;
  }

  async loadMCPSDK() {
    if (Client && StdioClientTransport) {
      return;
    }

    try {
      const sdk = await import("@modelcontextprotocol/sdk/client/index.js");
      const transport = await import("@modelcontextprotocol/sdk/client/stdio.js");
      Client = sdk.Client;
      StdioClientTransport = transport.StdioClientTransport;
    } catch (error) {
      throw new Error(`Failed to load MCP SDK: ${error.message}. Make sure @modelcontextprotocol/sdk is installed.`);
    }
  }

  // initialize and connect to CourseTable MCP server
  async connectCourseTable() {
    if (this.coursetableClient) {
      return this.coursetableClient;
    }

    try {
      await this.loadMCPSDK();
      const coursetablePath = path.join(__dirname, "../../coursetable-mcp");
      
      this.coursetableTransport = new StdioClientTransport({
        command: "npx",
        args: ["tsx", "src/index.ts"],
        cwd: coursetablePath,
        stderr: "overlapped",
        env: {
          CT_GRAPHQL_ENDPOINT: process.env.CT_GRAPHQL_ENDPOINT || "https://api.coursetable.com/ferry/v1/graphql",
          USE_MOCK_DATA: process.env.USE_MOCK_DATA || "false",
          CT_AUTH_COOKIE: process.env.CT_AUTH_COOKIE || "",
          CT_AUTH_TOKEN: process.env.CT_AUTH_TOKEN || "",
        },
      });

      this.coursetableClient = new Client({ name: "schedule-agent", version: "1.0.0" });
      await this.coursetableClient.connect(this.coursetableTransport, { timeout: 20000 });
      
      console.log("✅ Connected to CourseTable MCP server");
      return this.coursetableClient;
    } catch (error) {
      console.error("   Failed to connect to CourseTable MCP:", error.message);
      console.error("   Make sure:");
      console.error("   1. coursetable-mcp dependencies are installed (npm install)");
      console.error("   2. tsx is available (npx tsx --version)");
      console.error("   3. The coursetable-mcp directory exists at ../../coursetable-mcp");
      throw error;
    }
  }

  // initialize and connect to Optimizer MCP server
  async connectOptimizer() {
    if (this.optimizerClient) {
      return this.optimizerClient;
    }

    try {
      await this.loadMCPSDK();
      const optimizerPath = path.join(__dirname, "../../optimizer-mcp");
      
      this.optimizerTransport = new StdioClientTransport({
        command: "npx",
        args: ["tsx", "optimizer-mcp.ts"],
        cwd: optimizerPath,
        stderr: "overlapped",
        env: {
          NODE_ENV: process.env.NODE_ENV || "production",
        },
      });

      this.optimizerClient = new Client({ name: "schedule-agent", version: "1.0.0" });
      await this.optimizerClient.connect(this.optimizerTransport, { timeout: 20000 });
      
      console.log("   Connected to Optimizer MCP server");
      return this.optimizerClient;
    } catch (error) {
      console.error("Failed to connect to Optimizer MCP:", error.message);
      throw error;
    }
  }

  // connect to both MCP servers
  async connectAll() {
    try {
      await Promise.all([
        this.connectCourseTable(),
        this.connectOptimizer(),
      ]);
      console.log("All MCP servers connected");
    } catch (error) {
      console.error("Failed to connect to MCP servers:", error.message);
      throw error;
    }
  }

  // extract text content from MCP tool result
  getText(result) {
    const content = result?.content;
    if (Array.isArray(content) && content.length > 0) {
      const firstItem = content[0];
      if (firstItem?.type === "text" && typeof firstItem.text === "string") {
        return firstItem.text;
      }
    }
    return "";
  }

  // call CourseTable MCP tool
  async callCourseTable(toolName, arguments_) {
    try {
      const client = await this.connectCourseTable();
      if (!client) {
        throw new Error("CourseTable MCP client not connected");
      }
      
      const result = await client.callTool({ name: toolName, arguments: arguments_ });
      const text = this.getText(result);
      
      // check for errors in result
      if (result.isError) {
        throw new Error(`CourseTable tool error: ${text || result.error?.message || 'Unknown error'}`);
      }
      
      // try to parse as JSON, return as string if not valid JSON
      try {
        return JSON.parse(text);
      } catch {
        return { text, raw: result };
      }
    } catch (error) {
      console.error(`Error calling CourseTable tool ${toolName}:`, error.message);
      console.error(`   Arguments:`, JSON.stringify(arguments_).substring(0, 200));
      throw error;
    }
  }

  // call Optimizer MCP tool
  async callOptimizer(toolName, arguments_) {
    try {
      const client = await this.connectOptimizer();
      if (!client) {
        throw new Error("Optimizer MCP client not connected");
      }
      
      const result = await client.callTool({ name: toolName, arguments: arguments_ });
      const text = this.getText(result);
      
      // check for errors in result
      if (result.isError) {
        throw new Error(`Optimizer tool error: ${text || result.error?.message || 'Unknown error'}`);
      }
      
      // try to parse as JSON, return as string if not valid JSON
      try {
        return JSON.parse(text);
      } catch {
        return { text, raw: result };
      }
    } catch (error) {
      console.error(`Error calling Optimizer tool ${toolName}:`, error.message);
      console.error(`   Arguments:`, JSON.stringify(arguments_).substring(0, 200));
      throw error;
    }
  }

  // get list of available tools from both MCP servers
  async listTools() {
    try {
      const [coursetableClient, optimizerClient] = await Promise.all([
        this.connectCourseTable().catch(err => {
          console.warn("Could not connect to CourseTable MCP:", err.message);
          return null;
        }),
        this.connectOptimizer().catch(err => {
          console.warn("Could not connect to Optimizer MCP:", err.message);
          return null;
        }),
      ]);

      const results = await Promise.allSettled([
        coursetableClient ? coursetableClient.listTools() : Promise.resolve({ tools: [] }),
        optimizerClient ? optimizerClient.listTools() : Promise.resolve({ tools: [] }),
      ]);

      const coursetableTools = results[0].status === 'fulfilled' 
        ? (results[0].value.tools || [])
        : [];
      const optimizerTools = results[1].status === 'fulfilled'
        ? (results[1].value.tools || [])
        : [];

      return {
        coursetable: coursetableTools,
        optimizer: optimizerTools,
      };
    } catch (error) {
      console.error("Error listing tools:", error);
      // return empty arrays instead of throwing to allow server to start
      return {
        coursetable: [],
        optimizer: [],
      };
    }
  }

  // cleanup connections
  async disconnect() {
    try {
      if (this.coursetableClient) {
        await this.coursetableClient.close();
        this.coursetableClient = null;
      }
      if (this.optimizerClient) {
        await this.optimizerClient.close();
        this.optimizerClient = null;
      }
      console.log("✅ Disconnected from MCP servers");
    } catch (error) {
      console.error("Error disconnecting from MCP servers:", error);
    }
  }
}

module.exports = new MCPIntegration();
