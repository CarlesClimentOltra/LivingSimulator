//! How the towns evolve: population, homes, jobs, money, prices.
//!
//! `cargo run --release -p livingsim-core --example growth -- snapshots/*.bin.zst` prints a
//! line per town for each world snapshot given (e.g. the daily backups of the shared
//! world); `-- --simulate <days> [snapshot]` simulates from that snapshot (or a new world)
//! and prints a line per town every 30 days.
#![allow(clippy::disallowed_types, clippy::type_complexity)]
use livingsim_content::FirmKind;
use livingsim_core::systems::economy::TenureKind;
use livingsim_core::{time::TICKS_PER_DAY, World};

fn report(label: &str, w: &World) {
    for r in &w.regions {
        let s = r.stats();
        let e = &s.economy;
        let d = &s.demography;
        let c = &s.construction;
        let mortgages = r
            .systems
            .economy
            .tenure
            .iter()
            .filter(|t| t.kind == TenureKind::Mortgage)
            .count();
        let (free, homes) = r.homes_free_and_total();
        let closed = r
            .systems
            .economy
            .firms
            .iter()
            .filter(|f| !f.open && f.kind != FirmKind::Public)
            .count();
        println!(
            "{label} day {:>4} {:<10} pop {:>6} bld {:>5} homes {:>5} free {:>4} unemp {:>3}‰ births30 {:>3} deaths30 {:>3} in30 {:>3} out30 {:>3} sites {:>2} built {:>3} streets {:>3} savings ${:>6} meal {:>4}c rent ${:>5} owners {:>4} mortgages {:>4} closed {:>2} treasury ${:>8}",
            w.tick / TICKS_PER_DAY,
            s.name,
            s.population,
            s.buildings,
            homes,
            free,
            e.unemployment_permille,
            d.births_30d,
            d.deaths_30d,
            d.arrivals_30d,
            d.departures_30d,
            c.open.len(),
            c.finished,
            c.streets,
            s.avg_money_cents / 100,
            e.food_price_cents,
            e.avg_rent_cents / 100,
            e.owners,
            mortgages,
            closed,
            e.treasury_cents / 100,
        );
    }
}

/// Job seekers by education, and open positions by profession (first region).
fn seekers(w: &World) {
    let r = &w.regions[0];
    let cat = livingsim_core::catalog();
    let c = livingsim_core::content();
    let mut by_edu = [0u32; 4];
    for a in 0..r.agents.len() as u32 {
        if r.agents.alive(a)
            && !r.agents.is_visitor(a)
            && r.agents.schedule[a as usize] == cat.schedule_unemployed
        {
            by_edu[r.systems.demography.education_of(a).min(3) as usize] += 1;
        }
    }
    println!(
        "{}: job seekers by education (none, primary, secondary, degree): {by_edu:?}",
        r.name()
    );
    let mut open = std::collections::BTreeMap::new();
    for f in &r.systems.economy.firms {
        if !f.open {
            continue;
        }
        let def = &c.buildings[r.buildings.def[f.building as usize] as usize];
        for j in &def.jobs {
            let have = (0..r.agents.len())
                .filter(|&a| {
                    r.agents.work[a] == f.building && r.agents.profession[a] == j.profession
                })
                .count() as i64;
            *open
                .entry(c.professions[j.profession as usize].name.clone())
                .or_insert(0i64) += j.count as i64 - have;
        }
    }
    println!("open positions: {open:?}");
    // Per firm kind: open firms, staff / positions, firms that may hire (cash > 7 days of
    // payroll), losing money (7-day average), median cash.
    let mut kinds: std::collections::BTreeMap<String, (u32, i64, i64, u32, u32, Vec<i64>)> =
        Default::default();
    for f in &r.systems.economy.firms {
        if !f.open {
            continue;
        }
        let def = &c.buildings[r.buildings.def[f.building as usize] as usize];
        let staff: Vec<usize> = (0..r.agents.len())
            .filter(|&a| r.agents.work[a] == f.building && r.agents.profession[a] != u16::MAX)
            .collect();
        let payroll: i64 = staff
            .iter()
            .map(|&a| c.professions[r.agents.profession[a] as usize].wage_per_shift_cents)
            .sum();
        let fi = r
            .systems
            .economy
            .firms
            .iter()
            .position(|x| x.building == f.building)
            .unwrap() as u32;
        let e = kinds.entry(format!("{:?}", f.kind)).or_default();
        e.0 += 1;
        e.1 += staff.len() as i64 + r.remote_staff_of(fi) as i64;
        e.2 += def.jobs.iter().map(|j| j.count as i64).sum::<i64>();
        e.3 += u32::from(f.kind == FirmKind::Public || f.cash > payroll * 7);
        e.4 += u32::from(f.profit_avg < 0);
        e.5.push(f.cash);
    }
    let remote: usize = (0..r.systems.economy.firms.len() as u32)
        .map(|f| r.remote_staff_of(f))
        .sum();
    let y = &r.systems.economy.yesterday;
    println!(
        "  yesterday: hires {} layoffs {} bankruptcies {} reopenings {}",
        y.hires, y.layoffs, y.bankruptcies, y.reopenings
    );
    println!("  remote staff (commuters in): {remote}");
    for (k, (n, staff, pos, can, losing, mut cash)) in kinds {
        cash.sort();
        println!("  {k:<12} firms {n:>4} staff {staff:>5}/{pos:<5} can_hire {can:>4} losing {losing:>4} median cash ${}", cash[cash.len() / 2] / 100);
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--seekers") {
        let w = World::deserialize(&std::fs::read(&args[1]).expect("read")).expect("decode");
        seekers(&w);
        let mut w = w;
        for _ in 0..TICKS_PER_DAY / 60 {
            w.step_window();
        }
        println!("--- one day later");
        seekers(&w);
        return;
    }
    if args.first().map(String::as_str) == Some("--simulate") {
        let days: u32 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(365);
        let mut w = match args.get(2) {
            Some(p) => World::deserialize(&std::fs::read(p).expect("read snapshot"))
                .expect("decode snapshot"),
            None => World::new(1),
        };
        report("start", &w);
        let t0 = w.regions.first().map(|r| r.tick).unwrap_or(0);
        for d in 1..=days {
            for _ in 0..TICKS_PER_DAY / 60 {
                w.step_window();
            }
            if d % 30 == 0 {
                report(&format!("+{d:>4}"), &w);
            }
        }
        // What was built (or is being built) since the start.
        for r in &w.regions {
            for (fi, f) in r.systems.economy.firms.iter().enumerate() {
                if f.kind != livingsim_content::FirmKind::Construction {
                    continue;
                }
                let staff = (0..r.agents.len())
                    .filter(|&a| r.agents.work[a] == f.building)
                    .count();
                println!(
                    "{:<11} builder firm {fi}: open {} positions {} staff {staff} cash ${}",
                    r.name(),
                    f.open,
                    f.positions,
                    f.cash / 100
                );
            }
            for p in r.open_projects() {
                println!(
                    "{:<11}   open {:<22} {:?} next {:?} done {} units {:?}",
                    r.name(),
                    r.project_label(p),
                    p.phase,
                    p.next,
                    p.done,
                    p.units
                );
            }
            for p in &r.systems.construction.projects {
                if p.started < t0 {
                    continue;
                }
                let done = if p.finished > 0 {
                    format!("built in {} days", (p.finished - p.started) / TICKS_PER_DAY)
                } else {
                    "under way".into()
                };
                println!(
                    "{:<11} {:<24} {:?} {:?} {done}",
                    r.name(),
                    r.project_label(p),
                    p.purpose,
                    p.funder
                );
            }
        }
        return;
    }
    for p in &args {
        match World::deserialize(&std::fs::read(p).expect("read snapshot")) {
            Ok(w) => report(p.rsplit('/').next().unwrap_or(p), &w),
            Err(e) => eprintln!("{p}: {e}"),
        }
    }
}
