# Optimizer MCP Server

A Model Context Protocol (MCP) server that provides course schedule optimization using OR-Tools.

## Setup

### 1. Install Dependencies

```bash
cd optimizer-mcp
npm install
```

### 2. Install Python Dependencies

```bash
pip install ortools
```

### 3. Test the MCP Server

```bash
# Test with sample input
python3 optimizer.py < sample_input.json

# Test the MCP server
npx tsx test-mcp.ts
```

## Configuration for Claude Desktop

### Option 1: Using Claude Desktop's MCP Configuration

1. Open Claude Desktop
2. Go to Settings → MCP Servers
3. Add a new server with the following configuration:

```json
{
  "mcpServers": {
    "optimizer": {
      "command": "npx",
      "args": ["tsx", "optimizer-mcp.ts"],
      "cwd": "/Users/dilarabikmaz/Desktop/course-navigator/optimizer-mcp",
      "env": {
        "NODE_ENV": "production"
      }
    }
  }
}
```

### Option 2: Using the mcp.json file

The `mcp.json` file is already configured. You can reference it in your Claude Desktop configuration.

## Usage

Once configured, you can use the optimizer in Claude by calling the `optimize_schedule` tool with input in this format:

```json
{
  "solverTimeLimitSec": 3,
  "maxSchedules": 5,
  "courses": [
    {
      "title": "Course Title",
      "season": "202603",
      "credits": 1.0,
      "meetings": [
        {
          "days": ["M", "W", "F"],
          "startMinutes": 540,
          "endMinutes": 630,
          "building": "AKW",
          "room": "200"
        }
      ],
      "listings": [
        {
          "crn": 12345,
          "code": "CPSC 223",
          "section": "01"
        }
      ]
    }
  ],
  "hard": {
    "min_credits": 2,
    "max_credits": 4,
    "blocked": [
      {
        "day": "M",
        "startMinutes": 600,
        "endMinutes": 700
      }
    ]
  }
}
```

## Input Format

- **solverTimeLimitSec**: Maximum time for optimization (seconds)
- **maxSchedules**: Maximum number of schedules to return
- **courses**: Array of course objects with:
  - **title**: Course title
  - **season**: Season code (e.g., "202603")
  - **credits**: Credit value (float)
  - **meetings**: Array of meeting objects with:
    - **days**: Array of day codes ["M", "T", "W", "Th", "F", "Sa", "Su"]
    - **startMinutes**: Start time in minutes from midnight
    - **endMinutes**: End time in minutes from midnight
    - **building**: Building code (optional)
    - **room**: Room number (optional)
  - **listings**: Array of listing objects with:
    - **crn**: Course Registration Number
    - **code**: Course code (e.g., "CPSC 223")
    - **section**: Section number
- **hard**: Hard constraints with:
  - **min_credits**: Minimum total credits
  - **max_credits**: Maximum total credits
  - **blocked**: Array of blocked time slots

## Output Format

The optimizer returns:

```json
{
  "schedules": [
    {
      "sections": [11111, 22222],
      "credits": 2.0,
      "byDay": {
        "M": [
          {
            "crn": 11111,
            "title": "Course Title",
            "code": "CPSC 223",
            "start": 540,
            "end": 630,
            "building": "AKW",
            "room": "200"
          }
        ]
      }
    }
  ],
  "found": 1,
  "status": "OPTIMAL"
}
```

## Troubleshooting

1. **Python not found**: Make sure Python 3 is installed and in your PATH
2. **OR-Tools not found**: Run `pip install ortools`
3. **MCP server not starting**: Check that all Node.js dependencies are installed with `npm install`
4. **Permission errors**: Make sure the files are executable and the paths are correct
