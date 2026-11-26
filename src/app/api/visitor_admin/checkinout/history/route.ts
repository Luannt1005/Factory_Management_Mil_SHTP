export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getVisitorDbConnection } from '@/lib/visitor-db';
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/authOptions";
import { hasPageAccess } from '@/lib/auth-server';
import { closeStaleDaysSafe, parseDayParam } from '../_daily';

export async function GET(request: Request) {
    try {
        const session = await getServerSession(authOptions);

        if (!session || !session.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (!(await hasPageAccess('/visitoradmin/checkinout')) && !(await hasPageAccess('/visitoradmin'))) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const date = searchParams.get('date'); // YYYY-MM-DD
        // Optional range (YYYY-MM-DD): requests whose visit overlaps dateFrom..dateTo
        const dateFrom = searchParams.get('dateFrom');
        const dateTo = searchParams.get('dateTo');
        const category = searchParams.get('category');
        const site = searchParams.get('site');
        const search = searchParams.get('search'); // Request ID or submitter name
        const page = parseInt(searchParams.get('page') || '1');
        const limit = parseInt(searchParams.get('limit') || '15');
        const offset = (page - 1) * limit;

        const visitorPool = await getVisitorDbConnection();
        // Days left open before today are closed at 23:59 before anything is read
        await closeStaleDaysSafe(visitorPool);
        // Check-in status shown for this day (default: today)
        const day = parseDayParam(searchParams.get('day'));

const combinedRequestsCTE = `WITH CombinedRequests AS (
    SELECT 
        r.id::text AS "requestId",
        r.id::text AS "requestCode",
        COALESCE(p.name, p.email, 'Unknown') AS "submitterName",
        p.department AS "submitterDepartment",
        r."visitorCategory",
        r."visitingSite",
        r."purposeOfVisit",
        COALESCE(r."purposeDetail", (r.details::json)->>'purposeDetail', '') AS "purposeDetail",
        r."startDate",
        r."endDate",
        r.status,
        r."createdAt",
        r.visitors::text AS visitors_json,
        NULL::text AS "visitorCode_override",
        NULL::text AS "intervieweeName",
        NULL::text AS "jobTitle"
    FROM "VisitorRequest" r
    LEFT JOIN "User" p ON r."submitterId" = p.id
    WHERE r.status IN ('APPROVED', 'COMPLETE')

    UNION ALL

    SELECT 
        i.id::text AS "requestId",
        i."visitorCode" AS "requestCode",
        COALESCE(i."osName", 'HR / TA') AS "submitterName",
        'HR / Talent Acquisition' AS "submitterDepartment",
        'Interviewee' AS "visitorCategory",
        i."interviewArea" AS "visitingSite",
        'Interview for ' || i."jobTitle" AS "purposeOfVisit",
        COALESCE(i."interviewDepartment", i."interviewArea", '') AS "purposeDetail",
        i."startDate",
        i."startDate" AS "endDate",
        i.status,
        i."createdAt",
        NULL AS visitors_json,
        i."visitorCode" AS "visitorCode_override",
        i."intervieweeName" AS "intervieweeName",
        i."jobTitle" AS "jobTitle"
    FROM "IntervieweeRequest" i
)`;

        // Default to approved requests
        let whereConditions: string[] = [];
        const queryParams: (string | number | string[])[] = [];
        let paramCount = 1;

        if (date) {
            whereConditions.push(`r."startDate"::date <= $${paramCount}::date AND r."endDate"::date >= $${paramCount}::date`);
            queryParams.push(date);
            paramCount += 1;
        } else if (dateFrom || dateTo) {
            const from = dateFrom || dateTo;
            const to = dateTo || dateFrom;
            whereConditions.push(`r."startDate"::date <= $${paramCount + 1}::date AND r."endDate"::date >= $${paramCount}::date`);
            queryParams.push(from as string, to as string);
            paramCount += 2;
        }

        if (category) {
            const catList = category.split(',').map((c: string) => c.trim()).filter(Boolean);
            if (catList.length === 1) {
                whereConditions.push(`r."visitorCategory" = $${paramCount}`);
                queryParams.push(catList[0]);
                paramCount += 1;
            } else if (catList.length > 1) {
                whereConditions.push(`r."visitorCategory" = ANY($${paramCount}::text[])`);
                queryParams.push(catList);
                paramCount += 1;
            }
        }

        if (site) {
            const siteList = site.split(',').map((s: string) => s.trim()).filter(Boolean);
            if (siteList.length > 0) {
                const siteConds: string[] = [];
                for (const s of siteList) {
                    if (s === 'SHTP' || s === 'DDK') {
                        siteConds.push(`(r."visitingSite" = $${paramCount} OR r."visitingSite" = 'SHTP/DDK' OR r."visitingSite" = 'Both')`);
                        queryParams.push(s);
                        paramCount += 1;
                    } else if (s === 'SHTP/DDK') {
                        siteConds.push(`(r."visitingSite" = 'SHTP/DDK' OR r."visitingSite" = 'Both')`);
                    } else {
                        siteConds.push(`r."visitingSite" = $${paramCount}`);
                        queryParams.push(s);
                        paramCount += 1;
                    }
                }
                if (siteConds.length > 0) {
                    whereConditions.push(`(${siteConds.join(' OR ')})`);
                }
            }
        }

        if (search) {
            whereConditions.push(`(r."requestId" ILIKE $${paramCount} OR r."requestCode" ILIKE $${paramCount} OR r."submitterName" ILIKE $${paramCount} OR r."visitorCode_override" ILIKE $${paramCount} OR r."intervieweeName" ILIKE $${paramCount} OR r.visitors_json ILIKE $${paramCount})`);
            queryParams.push(`%${search}%`);
            paramCount += 1;
        }

        const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

        const countQuery = `
            ${combinedRequestsCTE}
            SELECT COUNT(*) 
            FROM CombinedRequests r
            ${whereClause}
        `;
        const { rows: countRows } = await visitorPool.query(countQuery, queryParams);
        const total = parseInt(countRows[0].count);

        // Main Query
        const mainQuery = `
            ${combinedRequestsCTE}
            SELECT 
                r."requestId",
                r."requestCode",
                r."submitterName",
                r."submitterDepartment",
                r."visitorCategory",
                r."visitingSite",
                r."purposeOfVisit",
                r."purposeDetail",
                r."startDate",
                r."endDate",
                r.status,
                r."createdAt",
                (
                    CASE 
                        WHEN r.visitors_json IS NOT NULL AND r.visitors_json != '' AND r.visitors_json != '[]' THEN
                            (
                                SELECT COALESCE(json_agg(
                                    json_build_object(
                                        'visitorName', COALESCE(v.elem->>'name', r."intervieweeName", 'Unknown'),
                                        'visitorTitle', COALESCE(v.elem->>'title', r."jobTitle", ''),
                                        'visitorCompany', COALESCE(v.elem->>'company', (r.visitors_json::json)->0->>'company', 'Candidate'),
                                        'submitterName', r."submitterName",
                                        'interviewDepartment', v.elem->>'interviewDepartment',
                                        'interviewerName', v.elem->>'interviewerName',
                                        'visitorCode', r."requestId" || 'V' || v.idx,
                                        'checkInOutStatus', CASE WHEN d.id IS NOT NULL THEN (CASE WHEN d.check_out_time IS NOT NULL THEN 'CHECKED_OUT' WHEN d.check_in_time IS NOT NULL THEN 'CHECKED_IN' ELSE 'PENDING' END) WHEN (c."checkInTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE) OR (c."checkInTime" IS NULL AND c."checkOutTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE))) THEN COALESCE(c.status, 'PENDING') ELSE 'PENDING' END,
                                        'cardNumber', c."cardNumber",
                                        'cardPrintedAt', (SELECT cp.last_printed_at FROM visitor_card_prints cp WHERE cp.visitor_code = UPPER(r."requestId" || 'V' || v.idx)),
                                        'cardIssuedAt', c."cardIssuedAt",
                                        'checkInTime', CASE WHEN d.id IS NOT NULL THEN d.check_in_time WHEN (c."checkInTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE) OR (c."checkInTime" IS NULL AND c."checkOutTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE))) THEN c."checkInTime" END,
                                        'checkOutTime', CASE WHEN d.id IS NOT NULL THEN d.check_out_time WHEN (c."checkInTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE) OR (c."checkInTime" IS NULL AND c."checkOutTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE))) THEN c."checkOutTime" END,
                                        'autoCheckedOut', COALESCE(d.auto_checked_out, FALSE),
                                        'checkInDays', (SELECT COUNT(*)::int FROM visitor_checkinout_days dd WHERE dd.visitor_code = UPPER(r."requestId" || 'V' || v.idx) AND dd.check_in_time IS NOT NULL),
                                        'visitorIndex', (v.idx::int - 1)
                                    ) ORDER BY v.idx ASC
                                ), '[]'::json)
                                FROM json_array_elements(r.visitors_json::json) WITH ORDINALITY v(elem, idx)
                                LEFT JOIN "VisitorCheckInOut" c ON r."requestId" = c."requestId" AND (v.idx::int - 1) = c."visitorIndex"
                                LEFT JOIN visitor_checkinout_days d ON d.visitor_code = UPPER(r."requestId" || 'V' || v.idx) AND d.visit_date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE)
                            )
                        ELSE
                            (
                                SELECT json_build_array(
                                    json_build_object(
                                        'visitorName', COALESCE(r."intervieweeName", 'Unknown'),
                                        'visitorTitle', COALESCE(r."jobTitle", ''),
                                        'visitorCompany', 'Candidate',
                                        'submitterName', r."submitterName",
                                        'interviewDepartment', '',
                                        'interviewerName', '',
                                        'visitorCode', COALESCE(r."visitorCode_override", r."requestId"),
                                        'checkInOutStatus', CASE WHEN d.id IS NOT NULL THEN (CASE WHEN d.check_out_time IS NOT NULL THEN 'CHECKED_OUT' WHEN d.check_in_time IS NOT NULL THEN 'CHECKED_IN' ELSE 'PENDING' END) WHEN (c."checkInTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE) OR (c."checkInTime" IS NULL AND c."checkOutTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE))) THEN COALESCE(c.status, 'PENDING') ELSE 'PENDING' END,
                                        'cardNumber', c."cardNumber",
                                        'cardPrintedAt', (SELECT cp.last_printed_at FROM visitor_card_prints cp WHERE cp.visitor_code = UPPER(COALESCE(r."visitorCode_override", r."requestId" || 'V1'))),
                                        'cardIssuedAt', c."cardIssuedAt",
                                        'checkInTime', CASE WHEN d.id IS NOT NULL THEN d.check_in_time WHEN (c."checkInTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE) OR (c."checkInTime" IS NULL AND c."checkOutTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE))) THEN c."checkInTime" END,
                                        'checkOutTime', CASE WHEN d.id IS NOT NULL THEN d.check_out_time WHEN (c."checkInTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE) OR (c."checkInTime" IS NULL AND c."checkOutTime"::date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE))) THEN c."checkOutTime" END,
                                        'autoCheckedOut', COALESCE(d.auto_checked_out, FALSE),
                                        'checkInDays', (SELECT COUNT(*)::int FROM visitor_checkinout_days dd WHERE dd.visitor_code = UPPER(COALESCE(r."visitorCode_override", r."requestId")) AND dd.check_in_time IS NOT NULL),
                                        'visitorIndex', 0
                                    )
                                )
                                FROM (SELECT 1) dummy
                                LEFT JOIN "VisitorCheckInOut" c ON r."requestId" = c."requestId" AND c."visitorIndex" = 0
                                LEFT JOIN visitor_checkinout_days d ON d.visitor_code = UPPER(COALESCE(r."visitorCode_override", r."requestId")) AND d.visit_date = COALESCE(NULLIF($${paramCount}, '')::date, CURRENT_DATE)
                            )
                    END
                ) AS visitors
            FROM CombinedRequests r
            ${whereClause}
            ORDER BY r."createdAt" DESC
            LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}
        `;
        queryParams.push(day ?? '', limit, offset);

        const { rows: requests } = await visitorPool.query(mainQuery, queryParams);

        return NextResponse.json({
            requests,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit)
            }
        }, { status: 200 });

    } catch (error) {
        console.error('Fetch check-in/out history error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
