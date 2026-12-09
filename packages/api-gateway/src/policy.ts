export type ApiRoutePolicy={route:string;methods:string[];auth:"anonymous"|"user"|"member"|"admin"|"service";financial:boolean};
export const API_ROUTE_POLICIES:readonly ApiRoutePolicy[]=[
 {route:"/v1/health",methods:["GET"],auth:"anonymous",financial:false},
 {route:"/v1/profile",methods:["GET","PATCH"],auth:"user",financial:false},
 {route:"/v1/organizations",methods:["GET","POST"],auth:"user",financial:false},
 {route:"/v1/organizations/:organizationId",methods:["GET","PATCH"],auth:"member",financial:false},
 {route:"/v1/ai/runs",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/payments/intents",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/transfers/intents",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/deposits/intents",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/withdrawals/intents",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/loans/applications",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/tontines/contributions",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/tontine/groups",methods:["GET","POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/commission-policies",methods:["GET","POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/commission-policies/:policyId/approve",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/commission-policies/:policyId/activate",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/roles",methods:["GET","POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/roles/:grantId/revoke",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/promotions",methods:["GET","POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/promotions/:campaignId/approve",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/promotions/:campaignId/activate",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/promotions/:campaignId/redemptions",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/protection-policies",methods:["GET","POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/protection-policies/:policyId/verify-insurer",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/protection-policies/:policyId/approve",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/protection-policies/:policyId/activate",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/protection-enrollments",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/tontine/groups/:groupId/protection-enrollments/:enrollmentId/premiums",methods:["POST"],auth:"admin",financial:false},
 {route:"/v1/education/actors/:actorId",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/education/sync/events",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/education/attendance",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/education/work-items",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/education/work-items/:workItemId/claim",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/education/work-items/:workItemId/resolve",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/education/service-requests",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/education/service-requests/:requestId/transition",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/commands",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/commands/:commandId/approve",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/dashboard",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/projects",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/sites",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/tasks",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/site-diary",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/events/stream",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/suppliers",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/materials",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/purchase-requests",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/purchase-orders",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/goods-receipts",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/inventory",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/equipment",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/equipment-maintenance",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/client/portal",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/client/projects/:projectId",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/construction/client/projects/:projectId/requests",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId/client-access",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId/client-access/:subjectId/revoke",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId/client-progress",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId/media-upload-intents",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/media-upload-intents/:intentId/complete",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId/media/:intentId/publish",methods:["POST"],auth:"member",financial:false},
 {route:"/v1/construction/projects/:projectId/invoices",methods:["GET"],auth:"member",financial:true},
 {route:"/v1/construction/projects/:projectId/invoices/create",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/construction/invoices/:invoiceId/items",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/construction/invoices/:invoiceId/issue",methods:["POST"],auth:"member",financial:true},
 {route:"/v1/construction/client/invoices",methods:["GET"],auth:"member",financial:true},
 {route:"/v1/construction/client/invoices/:invoiceId",methods:["GET"],auth:"member",financial:true},
 {route:"/v1/construction/client/media/:mediaId/content",methods:["GET"],auth:"member",financial:false},
 {route:"/v1/education/events/stream",methods:["GET"],auth:"member",financial:false},
];
const segments=(route:string)=>route.split("/").filter(Boolean);
const routeMatches=(pattern:string,actual:string):boolean=>{
 const p=segments(pattern), a=segments(actual);
 if(p.length!==a.length)return false;
 return p.every((part,index)=>part.startsWith(":")||part===a[index]);
};
export function resolveRoutePolicy(method:string,route:string):ApiRoutePolicy|null{
 const candidate=API_ROUTE_POLICIES.find(p=>routeMatches(p.route,route)&&p.methods.includes(method.toUpperCase()));
 return candidate??null;
}
export function isFinancialRoute(route:string):boolean{return /(^|\/)\b(payments?|wallets?|ledger|credit|loans?|transfers?|cash|withdrawals?|deposits?|tontines?|invoices?)\b/i.test(route);}
export function authorizeRoute(input:{method:string;route:string;authClass:ApiRoutePolicy["auth"]}):{allowed:boolean;reason:string;policy?:ApiRoutePolicy}{
 const policy=resolveRoutePolicy(input.method,input.route);
 if(!policy){
  if(isFinancialRoute(input.route)) return {allowed:false,reason:"FINANCIAL_CORE_DENY_BY_DEFAULT"};
  return {allowed:false,reason:"API_ROUTE_NOT_ALLOWLISTED"};
 }
 const rank={anonymous:0,user:1,member:2,admin:3,service:4} as const;
 return rank[input.authClass]>=rank[policy.auth]?{allowed:true,reason:"ALLOWED",policy}:{allowed:false,reason:"API_AUTH_INSUFFICIENT",policy};
}
