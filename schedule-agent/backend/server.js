// Integration: Claude API with MCP tools via function calling

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs').promises;
const path = require('path');
const mcpIntegration = require('./mcp-integration');

const app = express();
const PORT = process.env.PORT || 3001;

// middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// simple rate limiting
const requestCounts = new Map();
const RATE_LIMIT = 10; // requests per hour per IP
const RATE_WINDOW = 60 * 60 * 1000; // 1 hour in ms

function checkRateLimit(ip) {
  const now = Date.now();
  const record = requestCounts.get(ip) || { count: 0, resetAt: now + RATE_WINDOW };
  
  if (now > record.resetAt) {
    record.count = 0;
    record.resetAt = now + RATE_WINDOW;
  }
  
  record.count++;
  requestCounts.set(ip, record);
  
  return record.count <= RATE_LIMIT;
}

// initialize Anthropic client
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ERROR: ANTHROPIC_API_KEY not found in environment variables');
  console.error('Please create a .env file with your API key');
  process.exit(1);
}

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

// load agent system prompt
let AGENT_PROMPT = '';
let CLAUDE_TOOLS = [];


// convert MCP tool schema to Claude function definition
function convertMCPToolToClaudeFunction(mcpTool) {
  // MCP tools can have inputSchema or input_schema (handle both)
  const inputSchema = mcpTool.inputSchema || mcpTool.input_schema || {};
  const properties = {};
  const required = [];

  if (inputSchema.properties) {
    for (const [key, value] of Object.entries(inputSchema.properties)) {
      const prop = {
        type: value.type || 'string',
        description: value.description || '',
      };
      
      // handle nested objects (like the optimizer's 'hard' parameter)
      if (value.type === 'object') {
        if (value.properties) {
          prop.properties = {};
          for (const [nestedKey, nestedValue] of Object.entries(value.properties)) {
            prop.properties[nestedKey] = {
              type: nestedValue.type || 'string',
              description: nestedValue.description || '',
            };
            
            // handle nested arrays (like department_constraints)
            if (nestedValue.type === 'array' && nestedValue.items) {
              prop.properties[nestedKey].items = nestedValue.items;
            }
          }
        }
        // if it's an object but no properties, allow any object
        if (!prop.properties) {
          prop.properties = {};
        }
      }
      
      // handle arrays
      if (value.type === 'array') {
        prop.items = value.items || { type: 'object' };
      }
      
      // handle number constraints
      if (value.type === 'number' || value.type === 'integer') {
        if (value.minimum !== undefined) prop.minimum = value.minimum;
        if (value.maximum !== undefined) prop.maximum = value.maximum;
      }
      
      properties[key] = prop;
    }
  }

  if (inputSchema.required && Array.isArray(inputSchema.required)) {
    required.push(...inputSchema.required);
  }

  return {
    name: mcpTool.name,
    description: mcpTool.description || '',
    input_schema: {
      type: 'object',
      properties: Object.keys(properties).length > 0 ? properties : undefined,
      required: required.length > 0 ? required : undefined,
    },
  };
}

// load MCP tools and convert to Claude function definitions
async function loadMCPTools() {
  try {
    console.log('Connecting to MCP servers...');
    await mcpIntegration.connectAll();
    
    const tools = await mcpIntegration.listTools();
    
    // convert MCP tools to Claude function definitions
    const claudeTools = [];
    
    // add CourseTable tools
    for (const tool of tools.coursetable) {
      claudeTools.push(convertMCPToolToClaudeFunction(tool));
    }
    
    // add Optimizer tools
    for (const tool of tools.optimizer) {
      claudeTools.push(convertMCPToolToClaudeFunction(tool));
    }
    
    CLAUDE_TOOLS = claudeTools;
    console.log(`Loaded ${claudeTools.length} tools from MCP servers`);
    console.log(`CourseTable tools: ${tools.coursetable.length}`);
    console.log(`Optimizer tools: ${tools.optimizer.length}`);
    
    return claudeTools;
  } catch (error) {
    console.error('Failed to load MCP tools:', error.message);
    console.error('The server will start but tool calls will fail');
    return [];
  }
}

// execute a tool call via MCP integration
async function executeToolCall(toolName, arguments_) {
  try {
    // determine which MCP server to use based on tool name
    const coursetableTools = ['search_courses', 'get_course_by_crn', 'list_seasons', 'ct_health'];
    
    if (coursetableTools.includes(toolName)) {
      return await mcpIntegration.callCourseTable(toolName, arguments_);
    } else if (toolName === 'optimize_schedule') {
      return await mcpIntegration.callOptimizer(toolName, arguments_);
    } else {
      throw new Error(`Unknown tool: ${toolName}`);
    }
  } catch (error) {
    console.error(`Error executing tool ${toolName}:`, error);
    return {
      error: error.message,
      details: error.toString(),
    };
  }
}

async function loadAgentPrompt() {
  try {
    // agent_prompt.md is in the root directory (two levels up from backend/)
    AGENT_PROMPT = await fs.readFile(
      path.join(__dirname, '../agent_prompt.md'),
      'utf-8'
    );
    console.log('Agent prompt loaded:', AGENT_PROMPT.length, 'characters');
  } catch (error) {
    console.error('Failed to load agent_prompt.md:', error.message);
    console.error('Make sure agent_prompt.md exists in the parent directory');
    process.exit(1);
  }
}

/**
 * process a conversation with Claude, handling tool calls
 * @param {Array} messages - conversation messages
 * @param {number} maxIterations - maximum tool call iterations
 * @param {number} maxTokens - ,aximum tokens for response (default: 8000, use 32000 for large JSON)
 */
async function processWithClaude(messages, maxIterations = 10, maxTokens = 8000) {
  let currentMessages = [...messages];
  let iteration = 0;

  while (iteration < maxIterations) {
    iteration++;
    
    // call Claude API with retry logic for rate limits
    let response;
    let retries = 0;
    const maxRetries = 3;
    
    while (retries <= maxRetries) {
      try {
        response = await anthropic.messages.create({
          model: 'claude-sonnet-4-20250514',
          max_tokens: maxTokens,
          system: AGENT_PROMPT,
          messages: currentMessages,
          tools: CLAUDE_TOOLS.length > 0 ? CLAUDE_TOOLS : undefined,
          temperature: 0.7,
        });
        break; // success, exit retry loop
      } catch (error) {
        if (error.status === 429 && retries < maxRetries) {
          const waitTime = Math.pow(2, retries) * 1000; // Exponential backoff: 1s, 2s, 4s
          console.log(`Rate limit hit, waiting ${waitTime}ms before retry ${retries + 1}/${maxRetries}...`);
          await new Promise(resolve => setTimeout(resolve, waitTime));
          retries++;
          continue;
        }
        // if not a rate limit or max retries reached, throw the error
        throw error;
      }
    }
    
    // check if response was truncated
    if (response.stop_reason === 'max_tokens') {
      console.warn('Response was truncated (hit max_tokens limit)');
      console.warn(`Consider increasing max_tokens (current: ${maxTokens})`);
    }

    // add assistant's response to conversation
    currentMessages.push({
      role: 'assistant',
      content: response.content,
    });

    // check if Claude wants to use tools
    if (response.stop_reason === 'tool_use') {
      // execute all tool calls
      const toolResults = [];
      
      for (const contentBlock of response.content) {
        if (contentBlock.type === 'tool_use') {
          const { id, name, input } = contentBlock;
          
          console.log(`Executing tool: ${name}`);
          console.log(`Input: ${JSON.stringify(input).substring(0, 200)}...`);
          
          const result = await executeToolCall(name, input);
          
          toolResults.push({
            type: 'tool_result',
            tool_use_id: id,
            content: typeof result === 'string' 
              ? result 
              : JSON.stringify(result),
          });
        }
      }
      
      // add tool results to conversation
      if (toolResults.length > 0) {
        currentMessages.push({
          role: 'user',
          content: toolResults,
        });
      }
      
      // continue the loop to get Claude's response to tool results
      continue;
    } else {
      // claude finished responding (no more tool calls needed)
      return {
        messages: currentMessages,
        response: response,
        usage: response.usage,
      };
    }
  }

  // if we hit max iterations, return what we have
  console.warn(`Reached max iterations (${maxIterations}), returning current state`);
  return {
    messages: currentMessages,
    response: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  };
}

// Main endpoint: Create schedule
app.post('/api/create-schedule', async (req, res) => {
  const clientIp = req.ip || req.connection.remoteAddress;
  
  // Rate limiting
  if (!checkRateLimit(clientIp)) {
    return res.status(429).json({
      error: 'Rate limit exceeded',
      message: 'Please wait before making another request (limit: 10/hour)',
    });
  }
  
  try {
    const { userInput, conversationHistory = [] } = req.body;
    
    // Validate input
    if (!userInput || typeof userInput !== 'string') {
      return res.status(400).json({
        error: 'Invalid input',
        message: 'userInput must be a non-empty string',
      });
    }
    
    if (userInput.length > 5000) {
      return res.status(400).json({
        error: 'Input too long',
        message: 'Please keep your request under 5000 characters',
      });
    }
    
    console.log('\n' + '='.repeat(80));
    console.log('New Schedule Request');
    console.log('='.repeat(80));
    console.log('From:', clientIp);
    console.log('Input:', userInput.substring(0, 150) + '...');
    console.log('History length:', conversationHistory.length);
    console.log('='.repeat(80) + '\n');
    
    // build messages array (keep last 10 messages = 5 turns)
    const messages = [
      ...conversationHistory.slice(-10),
      {
        role: 'user',
        content: userInput,
      },
    ];
    
    // process with Claude (handles tool calls automatically)
    // use higher max_tokens (32k) to handle large JSON responses with many courses
    const result = await processWithClaude(messages, 10, 32000);
    
    // extract final text response
    const finalMessage = result.messages[result.messages.length - 1];
    let textContent = '';
    
    if (finalMessage && finalMessage.content) {
      const textBlocks = finalMessage.content
        .filter(block => block.type === 'text')
        .map(block => block.text);
      textContent = textBlocks.join('\n');
    }
    
    console.log('Response received');
    console.log('Stop reason:', result.response?.stop_reason || 'max_iterations');
    console.log('Input tokens:', result.usage.input_tokens);
    console.log('Output tokens:', result.usage.output_tokens);
    console.log('');
    
    // update conversation history (keep last 10 messages)
    const updatedHistory = result.messages.slice(-10);
    
    // send response
    res.json({
      response: textContent,
      conversationHistory: updatedHistory,
      usage: result.usage,
    });
    
  } catch (error) {
    console.error('Error processing request:', error.message);
    console.error('Stack:', error.stack);
    
    // handle specific Anthropic API errors
    if (error.status === 401) {
      return res.status(500).json({
        error: 'Authentication failed',
        message: 'Invalid API key. Please check your ANTHROPIC_API_KEY in .env file',
      });
    }
    
    if (error.status === 429) {
      const errorMessage = error.message || '';
      const isRateLimit = errorMessage.includes('rate_limit') || errorMessage.includes('rate limit');
      
      return res.status(429).json({
        error: 'API rate limit exceeded',
        message: isRateLimit 
          ? 'You\'ve hit the rate limit for Claude API (30,000 tokens/minute). Please wait a minute and try again, or reduce the complexity of your request.'
          : 'Too many requests to Claude API. Please try again later.',
        retry_after: 60,
      });
    }
    
    if (error.status === 529) {
      return res.status(503).json({
        error: 'Service overloaded',
        message: 'Claude API is temporarily overloaded. Please try again in a moment.',
      });
    }
    
    // generic error
    res.status(500).json({
      error: 'Server error',
      message: 'Failed to create schedule. Please try again.',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

// health check endpoint
app.get('/api/health', async (req, res) => {
  try {
    const toolsStatus = CLAUDE_TOOLS.length > 0 ? 'connected' : 'disconnected';
    res.json({
      status: 'ok',
      message: 'Yale Course Schedule Agent is running',
      version: '1.0.0',
      prompt_loaded: AGENT_PROMPT.length > 0,
      api_key_configured: !!process.env.ANTHROPIC_API_KEY,
      mcp_tools_loaded: CLAUDE_TOOLS.length,
      mcp_status: toolsStatus,
      environment: process.env.NODE_ENV || 'development',
    });
  } catch (error) {
    res.status(500).json({
      status: 'error',
      message: error.message,
    });
  }
});

// get agent prompt (for debugging only)
app.get('/api/prompt', (req, res) => {
  if (process.env.NODE_ENV !== 'development') {
    return res.status(403).json({ 
      error: 'Forbidden',
      message: 'This endpoint is only available in development mode'
    });
  }
  res.type('text/markdown').send(AGENT_PROMPT);
});

// serve frontend static files (in development)
if (process.env.NODE_ENV === 'development' || process.env.SERVE_FRONTEND === 'true') {
  const frontendPath = path.join(__dirname, '../frontend');
  app.use(express.static(frontendPath));
  
  // serve index.html for all non-API routes
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(path.join(frontendPath, 'index.html'));
    }
  });
}

// 404 handler for API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    error: 'Not found',
    message: `Cannot ${req.method} ${req.path}`,
  });
});

// error handling middleware
app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  res.status(500).json({
    error: 'Internal server error',
    message: 'Something went wrong on the server',
  });
});

// start server
async function startServer() {
  try {
    // load agent prompt first
    await loadAgentPrompt();
    
    // load MCP tools
    await loadMCPTools();
    
    // start listening
    app.listen(PORT, () => {
      console.log('\n' + '='.repeat(80));
      console.log('YALE COURSE SCHEDULE AGENT - BACKEND SERVER');
      console.log('='.repeat(80));
      console.log(`Server URL:        http://localhost:${PORT}`);
      console.log(`Agent prompt:      ${AGENT_PROMPT.length} characters loaded`);
      console.log(`MCP tools:         ${CLAUDE_TOOLS.length} tools available`);
      console.log(`API key:           ${process.env.ANTHROPIC_API_KEY ? '✅ Configured' : '❌ Missing'}`);
      console.log(`Environment:       ${process.env.NODE_ENV || 'development'}`);
      console.log(`Rate limit:        ${RATE_LIMIT} requests/hour per IP`);
      console.log('='.repeat(80));
      console.log('\n✨ Ready to help students create optimal schedules!\n');
      console.log('Endpoints:');
      console.log('   POST /api/create-schedule  - Generate schedules');
      console.log('   GET  /api/health           - Health check');
      console.log('   GET  /api/prompt           - View agent prompt (dev only)');
      console.log('');
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// graceful shutdown
async function shutdown() {
  console.log('\n   Shutting down gracefully...');
  try {
    await mcpIntegration.disconnect();
  } catch (error) {
    console.error('Error during shutdown:', error);
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// start the server
startServer().catch(error => {
  console.error('Fatal error during startup:', error);
  process.exit(1);
});
