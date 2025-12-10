from typing import List, Dict, Any
from ortools.sat.python import cp_model

DAY_INDEX = {"M":0, "T":1, "W":2, "Th":3, "F":4, "Sa":5, "Su":6}

def minutes(m):
    return None if m is None else int(m)

def overlap(a_start, a_end, b_start, b_end):
    return (a_start < b_end and a_end > b_start)

def optimize(payload: Dict[str, Any]) -> Dict[str, Any]:
    courses = payload["courses"]
    hard = payload.get("hard", {})
    min_credits = float(hard.get("min_credits", 0))
    max_credits = float(hard.get("max_credits", 5.5))
    target_count = hard.get("target_count")
    blocked = hard.get("blocked", [])
    department_constraints = hard.get("department_constraints", [])

    sections = []
    for c in courses:
        for l in c.get("listings", []):
            meetings_flat = []
            for m in c.get("meetings", []):
                for d in m.get("days", []):
                    if d not in DAY_INDEX:
                        continue
                    meetings_flat.append({
                        "day": d,
                        "start": minutes(m.get("startMinutes")),
                        "end": minutes(m.get("endMinutes")),
                        "building": m.get("building"),
                        "room": m.get("room"),
                    })
            # choose a sensible credit default if null
            credits = c.get("credits", 1.0) or 1.0
            code = l.get("code")
            department = None
            if isinstance(code, str):
                department = code.split()[0]

            sections.append({
                "crn": l.get("crn"),
                "code": l.get("code"),
                "section": l.get("section"),
                "title": c.get("title"),
                "season": c.get("season") or c.get("season_code"),
                "credits": float(credits),
                "meetings": meetings_flat,
                "department": department,
            })
    # create the model
    model = cp_model.CpModel()
    # create the variables
    x = {}
    for i, s in enumerate(sections):
        x[i] = model.NewBoolVar(f"x_{i}")

    # no overlaps (by day) using optional intervals
    # build intervals per day
    intervals_by_day = {k: [] for k in DAY_INDEX.keys()}
    for i, s in enumerate(sections):
        for mt in s["meetings"]:
            d = mt["day"]
            start = mt["start"]; end = mt["end"]
            dur = end - start
            
            # fixed start/end as IntVar constants
            s_var = model.NewIntVar(start, start, f"start_{i}_{d}_{start}")
            e_var = model.NewIntVar(end, end, f"end_{i}_{d}_{end}")
            itv = model.NewOptionalIntervalVar(s_var, dur, e_var, x[i], f"itv_{i}_{d}_{start}")
            intervals_by_day[d].append(itv)
    # add no-overlap constraints
    for d, itvs in intervals_by_day.items():
        if itvs:
            model.AddNoOverlap(itvs)
    
    # at most one section per course_code
    code_to_idxs = {}
    for i, s in enumerate(sections):
        code_to_idxs.setdefault(s["code"], []).append(i)
    for code, idxs in code_to_idxs.items():
        if len(idxs) > 1:
            model.Add(sum(x[i] for i in idxs) <= 1)
    
    # credit bounds
    total_credits = sum(int(round(sections[i]["credits"] * 100)) * x[i]for i in range(len(sections)))
    # Scale by 100 to keep ints
    model.Add(total_credits >= int(round(min_credits * 100)))
    model.Add(total_credits <= int(round(max_credits * 100)))

    # target count
    if target_count is not None:
        model.Add(sum(x[i] for i in range(len(sections))) == target_count)

    # department constraints
    for constraint in department_constraints or []:
        departments = set(constraint.get("departments") or [])
        if not departments:
            continue

        idxs = [i for i, s in enumerate(sections) if s.get("department") in departments]
        if not idxs:
            continue

        min_courses = constraint.get("min_courses")
        max_courses = constraint.get("max_courses")

        if min_courses is not None:
            model.Add(sum(x[i] for i in idxs) >= int(min_courses))
        if max_courses is not None:
            model.Add(sum(x[i] for i in idxs) <= int(max_courses))

    # blocked sections
    for b in blocked:
        bd = b["day"]; bstart = b["startMinutes"]; bend = b["endMinutes"]
        for i, s in enumerate(sections):
            for mt in s["meetings"]:
                if mt["day"] == bd and overlap(mt["start"], mt["end"], bstart, bend):
                    model.Add(x[i] == 0)

    # simple objective: maximize number of chosen sections (or tie-break)
    model.Maximize(sum(x.values()))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(payload.get("solverTimeLimitSec", 3))
    solver.parameters.num_search_workers = 8

    max_schedules = int(payload.get("maxSchedules", 5))
    solutions = []
    
    # find multiple solutions by iteratively solving and adding exclusion constraints
    final_status = cp_model.OPTIMAL
    for _ in range(max_schedules):
        status = solver.Solve(model)
        if status != cp_model.OPTIMAL and status != cp_model.FEASIBLE:
            # if we found solutions before this became infeasible, that's success
            if solutions:
                final_status = cp_model.OPTIMAL
            else:
                final_status = status
            break
            
        # extract current solution
        sel = [i for i in range(len(sections)) if solver.Value(x[i]) == 1]
        if not sel:
            break
            
        # build schedule object
        credits = sum(sections[i]["credits"] for i in sel)
        by_day = {k: [] for k in DAY_INDEX.keys()}
        for i in sel:
            for mt in sections[i]["meetings"]:
                by_day[mt["day"]].append({
                    "crn": sections[i]["crn"],
                    "title": sections[i]["title"],
                    "code": sections[i]["code"],
                    "start": mt["start"],
                    "end": mt["end"],
                    "building": mt["building"],
                    "room": mt["room"],
                })
        for d in by_day:
            by_day[d].sort(key=lambda r: r["start"])
        schedule = {
            "sections": [sections[i]["crn"] for i in sel],
            "credits": round(credits, 2),
            "byDay": by_day,
        }
        
        # check for duplicates
        if schedule not in solutions:
            solutions.append(schedule)
        
        # add constraint to exclude this solution
        # at least one variable must be different
        model.Add(sum(x[i] for i in sel) <= len(sel) - 1)
    return {
        "schedules": solutions,
        "found": len(solutions),
        "status": solver.StatusName(final_status)
    }

if __name__ == "__main__":
    import json, sys
    data = json.load(sys.stdin)
    print(json.dumps(optimize(data), indent=2))