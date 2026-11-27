/* Label Printing module — built from label-printing/src. Do not edit by hand. */
(()=>{var _b=Object.create;var Ns=Object.defineProperty;var Mb=Object.getOwnPropertyDescriptor;var Cb=Object.getOwnPropertyNames;var Ub=Object.getPrototypeOf,Ob=Object.prototype.hasOwnProperty;var he=(t,e)=>()=>{try{return e||t((e={exports:{}}).exports,e),e.exports}catch(a){throw e=0,a}};var qb=(t,e,a,l)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of Cb(e))!Ob.call(t,n)&&n!==a&&Ns(t,n,{get:()=>e[n],enumerable:!(l=Mb(e,n))||l.enumerable});return t};var Ra=(t,e,a)=>(a=t!=null?_b(Ub(t)):{},qb(e||!t||!t.__esModule?Ns(a,"default",{value:t,enumerable:!0}):a,t));var Os=he(U=>{"use strict";var mo=Symbol.for("react.transitional.element"),Bb=Symbol.for("react.portal"),wb=Symbol.for("react.fragment"),Hb=Symbol.for("react.strict_mode"),Yb=Symbol.for("react.profiler"),Gb=Symbol.for("react.consumer"),Qb=Symbol.for("react.context"),Lb=Symbol.for("react.forward_ref"),jb=Symbol.for("react.suspense"),kb=Symbol.for("react.memo"),zs=Symbol.for("react.lazy"),Xb=Symbol.for("react.activity"),Es=Symbol.iterator;function Zb(t){return t===null||typeof t!="object"?null:(t=Es&&t[Es]||t["@@iterator"],typeof t=="function"?t:null)}var Rs={isMounted:function(){return!1},enqueueForceUpdate:function(){},enqueueReplaceState:function(){},enqueueSetState:function(){}},_s=Object.assign,Ms={};function tl(t,e,a){this.props=t,this.context=e,this.refs=Ms,this.updater=a||Rs}tl.prototype.isReactComponent={};tl.prototype.setState=function(t,e){if(typeof t!="object"&&typeof t!="function"&&t!=null)throw Error("takes an object of state variables to update or a function which returns an object of state variables.");this.updater.enqueueSetState(this,t,e,"setState")};tl.prototype.forceUpdate=function(t){this.updater.enqueueForceUpdate(this,t,"forceUpdate")};function Cs(){}Cs.prototype=tl.prototype;function go(t,e,a){this.props=t,this.context=e,this.refs=Ms,this.updater=a||Rs}var po=go.prototype=new Cs;po.constructor=go;_s(po,tl.prototype);po.isPureReactComponent=!0;var Ds=Array.isArray;function fo(){}var et={H:null,A:null,T:null,S:null},Us=Object.prototype.hasOwnProperty;function bo(t,e,a){var l=a.ref;return{$$typeof:mo,type:t,key:e,ref:l!==void 0?l:null,props:a}}function Vb(t,e){return bo(t.type,e,t.props)}function yo(t){return typeof t=="object"&&t!==null&&t.$$typeof===mo}function Kb(t){var e={"=":"=0",":":"=2"};return"$"+t.replace(/[=:]/g,function(a){return e[a]})}var As=/\/+/g;function so(t,e){return typeof t=="object"&&t!==null&&t.key!=null?Kb(""+t.key):e.toString(36)}function Jb(t){switch(t.status){case"fulfilled":return t.value;case"rejected":throw t.reason;default:switch(typeof t.status=="string"?t.then(fo,fo):(t.status="pending",t.then(function(e){t.status==="pending"&&(t.status="fulfilled",t.value=e)},function(e){t.status==="pending"&&(t.status="rejected",t.reason=e)})),t.status){case"fulfilled":return t.value;case"rejected":throw t.reason}}throw t}function Ia(t,e,a,l,n){var i=typeof t;(i==="undefined"||i==="boolean")&&(t=null);var u=!1;if(t===null)u=!0;else switch(i){case"bigint":case"string":case"number":u=!0;break;case"object":switch(t.$$typeof){case mo:case Bb:u=!0;break;case zs:return u=t._init,Ia(u(t._payload),e,a,l,n)}}if(u)return n=n(t),u=l===""?"."+so(t,0):l,Ds(n)?(a="",u!=null&&(a=u.replace(As,"$&/")+"/"),Ia(n,e,a,"",function(m){return m})):n!=null&&(yo(n)&&(n=Vb(n,a+(n.key==null||t&&t.key===n.key?"":(""+n.key).replace(As,"$&/")+"/")+u)),e.push(n)),1;u=0;var c=l===""?".":l+":";if(Ds(t))for(var s=0;s<t.length;s++)l=t[s],i=c+so(l,s),u+=Ia(l,e,a,i,n);else if(s=Zb(t),typeof s=="function")for(t=s.call(t),s=0;!(l=t.next()).done;)l=l.value,i=c+so(l,s++),u+=Ia(l,e,a,i,n);else if(i==="object"){if(typeof t.then=="function")return Ia(Jb(t),e,a,l,n);throw e=String(t),Error("Objects are not valid as a React child (found: "+(e==="[object Object]"?"object with keys {"+Object.keys(t).join(", ")+"}":e)+"). If you meant to render a collection of children, use an array instead.")}return u}function yi(t,e,a){if(t==null)return t;var l=[],n=0;return Ia(t,l,"","",function(i){return e.call(a,i,n++)}),l}function Pb(t){if(t._status===-1){var e=t._result;e=e(),e.then(function(a){(t._status===0||t._status===-1)&&(t._status=1,t._result=a)},function(a){(t._status===0||t._status===-1)&&(t._status=2,t._result=a)}),t._status===-1&&(t._status=0,t._result=e)}if(t._status===1)return t._result.default;throw t._result}var Ts=typeof reportError=="function"?reportError:function(t){if(typeof window=="object"&&typeof window.ErrorEvent=="function"){var e=new window.ErrorEvent("error",{bubbles:!0,cancelable:!0,message:typeof t=="object"&&t!==null&&typeof t.message=="string"?String(t.message):String(t),error:t});if(!window.dispatchEvent(e))return}else if(typeof process=="object"&&typeof process.emit=="function"){process.emit("uncaughtException",t);return}console.error(t)},$b={map:yi,forEach:function(t,e,a){yi(t,function(){e.apply(this,arguments)},a)},count:function(t){var e=0;return yi(t,function(){e++}),e},toArray:function(t){return yi(t,function(e){return e})||[]},only:function(t){if(!yo(t))throw Error("React.Children.only expected to receive a single React element child.");return t}};U.Activity=Xb;U.Children=$b;U.Component=tl;U.Fragment=wb;U.Profiler=Yb;U.PureComponent=go;U.StrictMode=Hb;U.Suspense=jb;U.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE=et;U.__COMPILER_RUNTIME={__proto__:null,c:function(t){return et.H.useMemoCache(t)}};U.cache=function(t){return function(){return t.apply(null,arguments)}};U.cacheSignal=function(){return null};U.cloneElement=function(t,e,a){if(t==null)throw Error("The argument must be a React element, but you passed "+t+".");var l=_s({},t.props),n=t.key;if(e!=null)for(i in e.key!==void 0&&(n=""+e.key),e)!Us.call(e,i)||i==="key"||i==="__self"||i==="__source"||i==="ref"&&e.ref===void 0||(l[i]=e[i]);var i=arguments.length-2;if(i===1)l.children=a;else if(1<i){for(var u=Array(i),c=0;c<i;c++)u[c]=arguments[c+2];l.children=u}return bo(t.type,n,l)};U.createContext=function(t){return t={$$typeof:Qb,_currentValue:t,_currentValue2:t,_threadCount:0,Provider:null,Consumer:null},t.Provider=t,t.Consumer={$$typeof:Gb,_context:t},t};U.createElement=function(t,e,a){var l,n={},i=null;if(e!=null)for(l in e.key!==void 0&&(i=""+e.key),e)Us.call(e,l)&&l!=="key"&&l!=="__self"&&l!=="__source"&&(n[l]=e[l]);var u=arguments.length-2;if(u===1)n.children=a;else if(1<u){for(var c=Array(u),s=0;s<u;s++)c[s]=arguments[s+2];n.children=c}if(t&&t.defaultProps)for(l in u=t.defaultProps,u)n[l]===void 0&&(n[l]=u[l]);return bo(t,i,n)};U.createRef=function(){return{current:null}};U.forwardRef=function(t){return{$$typeof:Lb,render:t}};U.isValidElement=yo;U.lazy=function(t){return{$$typeof:zs,_payload:{_status:-1,_result:t},_init:Pb}};U.memo=function(t,e){return{$$typeof:kb,type:t,compare:e===void 0?null:e}};U.startTransition=function(t){var e=et.T,a={};et.T=a;try{var l=t(),n=et.S;n!==null&&n(a,l),typeof l=="object"&&l!==null&&typeof l.then=="function"&&l.then(fo,Ts)}catch(i){Ts(i)}finally{e!==null&&a.types!==null&&(e.types=a.types),et.T=e}};U.unstable_useCacheRefresh=function(){return et.H.useCacheRefresh()};U.use=function(t){return et.H.use(t)};U.useActionState=function(t,e,a){return et.H.useActionState(t,e,a)};U.useCallback=function(t,e){return et.H.useCallback(t,e)};U.useContext=function(t){return et.H.useContext(t)};U.useDebugValue=function(){};U.useDeferredValue=function(t,e){return et.H.useDeferredValue(t,e)};U.useEffect=function(t,e){return et.H.useEffect(t,e)};U.useEffectEvent=function(t){return et.H.useEffectEvent(t)};U.useId=function(){return et.H.useId()};U.useImperativeHandle=function(t,e,a){return et.H.useImperativeHandle(t,e,a)};U.useInsertionEffect=function(t,e){return et.H.useInsertionEffect(t,e)};U.useLayoutEffect=function(t,e){return et.H.useLayoutEffect(t,e)};U.useMemo=function(t,e){return et.H.useMemo(t,e)};U.useOptimistic=function(t,e){return et.H.useOptimistic(t,e)};U.useReducer=function(t,e,a){return et.H.useReducer(t,e,a)};U.useRef=function(t){return et.H.useRef(t)};U.useState=function(t){return et.H.useState(t)};U.useSyncExternalStore=function(t,e,a){return et.H.useSyncExternalStore(t,e,a)};U.useTransition=function(){return et.H.useTransition()};U.version="19.2.0"});var Wl=he((kh,qs)=>{"use strict";qs.exports=Os()});var Xs=he(ut=>{"use strict";function So(t,e){var a=t.length;t.push(e);t:for(;0<a;){var l=a-1>>>1,n=t[l];if(0<hi(n,e))t[l]=e,t[a]=n,a=l;else break t}}function ve(t){return t.length===0?null:t[0]}function xi(t){if(t.length===0)return null;var e=t[0],a=t.pop();if(a!==e){t[0]=a;t:for(var l=0,n=t.length,i=n>>>1;l<i;){var u=2*(l+1)-1,c=t[u],s=u+1,m=t[s];if(0>hi(c,a))s<n&&0>hi(m,c)?(t[l]=m,t[s]=a,l=s):(t[l]=c,t[u]=a,l=u);else if(s<n&&0>hi(m,a))t[l]=m,t[s]=a,l=s;else break t}}return e}function hi(t,e){var a=t.sortIndex-e.sortIndex;return a!==0?a:t.id-e.id}ut.unstable_now=void 0;typeof performance=="object"&&typeof performance.now=="function"?(Bs=performance,ut.unstable_now=function(){return Bs.now()}):(ho=Date,ws=ho.now(),ut.unstable_now=function(){return ho.now()-ws});var Bs,ho,ws,ze=[],We=[],Wb=1,ee=null,Mt=3,No=!1,Fl=!1,Il=!1,Eo=!1,Gs=typeof setTimeout=="function"?setTimeout:null,Qs=typeof clearTimeout=="function"?clearTimeout:null,Hs=typeof setImmediate!="undefined"?setImmediate:null;function vi(t){for(var e=ve(We);e!==null;){if(e.callback===null)xi(We);else if(e.startTime<=t)xi(We),e.sortIndex=e.expirationTime,So(ze,e);else break;e=ve(We)}}function Do(t){if(Il=!1,vi(t),!Fl)if(ve(ze)!==null)Fl=!0,al||(al=!0,el());else{var e=ve(We);e!==null&&Ao(Do,e.startTime-t)}}var al=!1,tn=-1,Ls=5,js=-1;function ks(){return Eo?!0:!(ut.unstable_now()-js<Ls)}function vo(){if(Eo=!1,al){var t=ut.unstable_now();js=t;var e=!0;try{t:{Fl=!1,Il&&(Il=!1,Qs(tn),tn=-1),No=!0;var a=Mt;try{e:{for(vi(t),ee=ve(ze);ee!==null&&!(ee.expirationTime>t&&ks());){var l=ee.callback;if(typeof l=="function"){ee.callback=null,Mt=ee.priorityLevel;var n=l(ee.expirationTime<=t);if(t=ut.unstable_now(),typeof n=="function"){ee.callback=n,vi(t),e=!0;break e}ee===ve(ze)&&xi(ze),vi(t)}else xi(ze);ee=ve(ze)}if(ee!==null)e=!0;else{var i=ve(We);i!==null&&Ao(Do,i.startTime-t),e=!1}}break t}finally{ee=null,Mt=a,No=!1}e=void 0}}finally{e?el():al=!1}}}var el;typeof Hs=="function"?el=function(){Hs(vo)}:typeof MessageChannel!="undefined"?(xo=new MessageChannel,Ys=xo.port2,xo.port1.onmessage=vo,el=function(){Ys.postMessage(null)}):el=function(){Gs(vo,0)};var xo,Ys;function Ao(t,e){tn=Gs(function(){t(ut.unstable_now())},e)}ut.unstable_IdlePriority=5;ut.unstable_ImmediatePriority=1;ut.unstable_LowPriority=4;ut.unstable_NormalPriority=3;ut.unstable_Profiling=null;ut.unstable_UserBlockingPriority=2;ut.unstable_cancelCallback=function(t){t.callback=null};ut.unstable_forceFrameRate=function(t){0>t||125<t?console.error("forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported"):Ls=0<t?Math.floor(1e3/t):5};ut.unstable_getCurrentPriorityLevel=function(){return Mt};ut.unstable_next=function(t){switch(Mt){case 1:case 2:case 3:var e=3;break;default:e=Mt}var a=Mt;Mt=e;try{return t()}finally{Mt=a}};ut.unstable_requestPaint=function(){Eo=!0};ut.unstable_runWithPriority=function(t,e){switch(t){case 1:case 2:case 3:case 4:case 5:break;default:t=3}var a=Mt;Mt=t;try{return e()}finally{Mt=a}};ut.unstable_scheduleCallback=function(t,e,a){var l=ut.unstable_now();switch(typeof a=="object"&&a!==null?(a=a.delay,a=typeof a=="number"&&0<a?l+a:l):a=l,t){case 1:var n=-1;break;case 2:n=250;break;case 5:n=1073741823;break;case 4:n=1e4;break;default:n=5e3}return n=a+n,t={id:Wb++,callback:e,priorityLevel:t,startTime:a,expirationTime:n,sortIndex:-1},a>l?(t.sortIndex=a,So(We,t),ve(ze)===null&&t===ve(We)&&(Il?(Qs(tn),tn=-1):Il=!0,Ao(Do,a-l))):(t.sortIndex=n,So(ze,t),Fl||No||(Fl=!0,al||(al=!0,el()))),t};ut.unstable_shouldYield=ks;ut.unstable_wrapCallback=function(t){var e=Mt;return function(){var a=Mt;Mt=e;try{return t.apply(this,arguments)}finally{Mt=a}}}});var Vs=he((Zh,Zs)=>{"use strict";Zs.exports=Xs()});var Js=he(Ut=>{"use strict";var Fb=Wl();function Ks(t){var e="https://react.dev/errors/"+t;if(1<arguments.length){e+="?args[]="+encodeURIComponent(arguments[1]);for(var a=2;a<arguments.length;a++)e+="&args[]="+encodeURIComponent(arguments[a])}return"Minified React error #"+t+"; visit "+e+" for the full message or use the non-minified dev environment for full errors and additional helpful warnings."}function Fe(){}var Ct={d:{f:Fe,r:function(){throw Error(Ks(522))},D:Fe,C:Fe,L:Fe,m:Fe,X:Fe,S:Fe,M:Fe},p:0,findDOMNode:null},Ib=Symbol.for("react.portal");function t0(t,e,a){var l=3<arguments.length&&arguments[3]!==void 0?arguments[3]:null;return{$$typeof:Ib,key:l==null?null:""+l,children:t,containerInfo:e,implementation:a}}var en=Fb.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;function Si(t,e){if(t==="font")return"";if(typeof e=="string")return e==="use-credentials"?e:""}Ut.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE=Ct;Ut.createPortal=function(t,e){var a=2<arguments.length&&arguments[2]!==void 0?arguments[2]:null;if(!e||e.nodeType!==1&&e.nodeType!==9&&e.nodeType!==11)throw Error(Ks(299));return t0(t,e,null,a)};Ut.flushSync=function(t){var e=en.T,a=Ct.p;try{if(en.T=null,Ct.p=2,t)return t()}finally{en.T=e,Ct.p=a,Ct.d.f()}};Ut.preconnect=function(t,e){typeof t=="string"&&(e?(e=e.crossOrigin,e=typeof e=="string"?e==="use-credentials"?e:"":void 0):e=null,Ct.d.C(t,e))};Ut.prefetchDNS=function(t){typeof t=="string"&&Ct.d.D(t)};Ut.preinit=function(t,e){if(typeof t=="string"&&e&&typeof e.as=="string"){var a=e.as,l=Si(a,e.crossOrigin),n=typeof e.integrity=="string"?e.integrity:void 0,i=typeof e.fetchPriority=="string"?e.fetchPriority:void 0;a==="style"?Ct.d.S(t,typeof e.precedence=="string"?e.precedence:void 0,{crossOrigin:l,integrity:n,fetchPriority:i}):a==="script"&&Ct.d.X(t,{crossOrigin:l,integrity:n,fetchPriority:i,nonce:typeof e.nonce=="string"?e.nonce:void 0})}};Ut.preinitModule=function(t,e){if(typeof t=="string")if(typeof e=="object"&&e!==null){if(e.as==null||e.as==="script"){var a=Si(e.as,e.crossOrigin);Ct.d.M(t,{crossOrigin:a,integrity:typeof e.integrity=="string"?e.integrity:void 0,nonce:typeof e.nonce=="string"?e.nonce:void 0})}}else e==null&&Ct.d.M(t)};Ut.preload=function(t,e){if(typeof t=="string"&&typeof e=="object"&&e!==null&&typeof e.as=="string"){var a=e.as,l=Si(a,e.crossOrigin);Ct.d.L(t,a,{crossOrigin:l,integrity:typeof e.integrity=="string"?e.integrity:void 0,nonce:typeof e.nonce=="string"?e.nonce:void 0,type:typeof e.type=="string"?e.type:void 0,fetchPriority:typeof e.fetchPriority=="string"?e.fetchPriority:void 0,referrerPolicy:typeof e.referrerPolicy=="string"?e.referrerPolicy:void 0,imageSrcSet:typeof e.imageSrcSet=="string"?e.imageSrcSet:void 0,imageSizes:typeof e.imageSizes=="string"?e.imageSizes:void 0,media:typeof e.media=="string"?e.media:void 0})}};Ut.preloadModule=function(t,e){if(typeof t=="string")if(e){var a=Si(e.as,e.crossOrigin);Ct.d.m(t,{as:typeof e.as=="string"&&e.as!=="script"?e.as:void 0,crossOrigin:a,integrity:typeof e.integrity=="string"?e.integrity:void 0})}else Ct.d.m(t)};Ut.requestFormReset=function(t){Ct.d.r(t)};Ut.unstable_batchedUpdates=function(t,e){return t(e)};Ut.useFormState=function(t,e,a){return en.H.useFormState(t,e,a)};Ut.useFormStatus=function(){return en.H.useHostTransitionStatus()};Ut.version="19.2.0"});var Ws=he((Kh,$s)=>{"use strict";function Ps(){if(!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__=="undefined"||typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE!="function"))try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(Ps)}catch(t){console.error(t)}}Ps(),$s.exports=Js()});var sp=he(Vu=>{"use strict";var xt=Vs(),Df=Wl(),e0=Ws();function N(t){var e="https://react.dev/errors/"+t;if(1<arguments.length){e+="?args[]="+encodeURIComponent(arguments[1]);for(var a=2;a<arguments.length;a++)e+="&args[]="+encodeURIComponent(arguments[a])}return"Minified React error #"+t+"; visit "+e+" for the full message or use the non-minified dev environment for full errors and additional helpful warnings."}function Af(t){return!(!t||t.nodeType!==1&&t.nodeType!==9&&t.nodeType!==11)}function jn(t){var e=t,a=t;if(t.alternate)for(;e.return;)e=e.return;else{t=e;do e=t,(e.flags&4098)!==0&&(a=e.return),t=e.return;while(t)}return e.tag===3?a:null}function Tf(t){if(t.tag===13){var e=t.memoizedState;if(e===null&&(t=t.alternate,t!==null&&(e=t.memoizedState)),e!==null)return e.dehydrated}return null}function zf(t){if(t.tag===31){var e=t.memoizedState;if(e===null&&(t=t.alternate,t!==null&&(e=t.memoizedState)),e!==null)return e.dehydrated}return null}function Fs(t){if(jn(t)!==t)throw Error(N(188))}function a0(t){var e=t.alternate;if(!e){if(e=jn(t),e===null)throw Error(N(188));return e!==t?null:t}for(var a=t,l=e;;){var n=a.return;if(n===null)break;var i=n.alternate;if(i===null){if(l=n.return,l!==null){a=l;continue}break}if(n.child===i.child){for(i=n.child;i;){if(i===a)return Fs(n),t;if(i===l)return Fs(n),e;i=i.sibling}throw Error(N(188))}if(a.return!==l.return)a=n,l=i;else{for(var u=!1,c=n.child;c;){if(c===a){u=!0,a=n,l=i;break}if(c===l){u=!0,l=n,a=i;break}c=c.sibling}if(!u){for(c=i.child;c;){if(c===a){u=!0,a=i,l=n;break}if(c===l){u=!0,l=i,a=n;break}c=c.sibling}if(!u)throw Error(N(189))}}if(a.alternate!==l)throw Error(N(190))}if(a.tag!==3)throw Error(N(188));return a.stateNode.current===a?t:e}function Rf(t){var e=t.tag;if(e===5||e===26||e===27||e===6)return t;for(t=t.child;t!==null;){if(e=Rf(t),e!==null)return e;t=t.sibling}return null}var nt=Object.assign,l0=Symbol.for("react.element"),Ni=Symbol.for("react.transitional.element"),sn=Symbol.for("react.portal"),cl=Symbol.for("react.fragment"),_f=Symbol.for("react.strict_mode"),ic=Symbol.for("react.profiler"),Mf=Symbol.for("react.consumer"),Be=Symbol.for("react.context"),tr=Symbol.for("react.forward_ref"),uc=Symbol.for("react.suspense"),oc=Symbol.for("react.suspense_list"),er=Symbol.for("react.memo"),Ie=Symbol.for("react.lazy"),cc=Symbol.for("react.activity"),n0=Symbol.for("react.memo_cache_sentinel"),Is=Symbol.iterator;function an(t){return t===null||typeof t!="object"?null:(t=Is&&t[Is]||t["@@iterator"],typeof t=="function"?t:null)}var i0=Symbol.for("react.client.reference");function rc(t){if(t==null)return null;if(typeof t=="function")return t.$$typeof===i0?null:t.displayName||t.name||null;if(typeof t=="string")return t;switch(t){case cl:return"Fragment";case ic:return"Profiler";case _f:return"StrictMode";case uc:return"Suspense";case oc:return"SuspenseList";case cc:return"Activity"}if(typeof t=="object")switch(t.$$typeof){case sn:return"Portal";case Be:return t.displayName||"Context";case Mf:return(t._context.displayName||"Context")+".Consumer";case tr:var e=t.render;return t=t.displayName,t||(t=e.displayName||e.name||"",t=t!==""?"ForwardRef("+t+")":"ForwardRef"),t;case er:return e=t.displayName||null,e!==null?e:rc(t.type)||"Memo";case Ie:e=t._payload,t=t._init;try{return rc(t(e))}catch(a){}}return null}var dn=Array.isArray,M=Df.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,X=e0.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,qa={pending:!1,data:null,method:null,action:null},sc=[],rl=-1;function De(t){return{current:t}}function Et(t){0>rl||(t.current=sc[rl],sc[rl]=null,rl--)}function tt(t,e){rl++,sc[rl]=t.current,t.current=e}var Ee=De(null),Rn=De(null),sa=De(null),eu=De(null);function au(t,e){switch(tt(sa,e),tt(Rn,t),tt(Ee,null),e.nodeType){case 9:case 11:t=(t=e.documentElement)&&(t=t.namespaceURI)?of(t):0;break;default:if(t=e.tagName,e=e.namespaceURI)e=of(e),t=$g(e,t);else switch(t){case"svg":t=1;break;case"math":t=2;break;default:t=0}}Et(Ee),tt(Ee,t)}function zl(){Et(Ee),Et(Rn),Et(sa)}function dc(t){t.memoizedState!==null&&tt(eu,t);var e=Ee.current,a=$g(e,t.type);e!==a&&(tt(Rn,t),tt(Ee,a))}function lu(t){Rn.current===t&&(Et(Ee),Et(Rn)),eu.current===t&&(Et(eu),Gn._currentValue=qa)}var To,td;function Ma(t){if(To===void 0)try{throw Error()}catch(a){var e=a.stack.trim().match(/\n( *(at )?)/);To=e&&e[1]||"",td=-1<a.stack.indexOf(`
    at`)?" (<anonymous>)":-1<a.stack.indexOf("@")?"@unknown:0:0":""}return`
`+To+t+td}var zo=!1;function Ro(t,e){if(!t||zo)return"";zo=!0;var a=Error.prepareStackTrace;Error.prepareStackTrace=void 0;try{var l={DetermineComponentFrameRoot:function(){try{if(e){var v=function(){throw Error()};if(Object.defineProperty(v.prototype,"props",{set:function(){throw Error()}}),typeof Reflect=="object"&&Reflect.construct){try{Reflect.construct(v,[])}catch(y){var b=y}Reflect.construct(t,[],v)}else{try{v.call()}catch(y){b=y}t.call(v.prototype)}}else{try{throw Error()}catch(y){b=y}(v=t())&&typeof v.catch=="function"&&v.catch(function(){})}}catch(y){if(y&&b&&typeof y.stack=="string")return[y.stack,b.stack]}return[null,null]}};l.DetermineComponentFrameRoot.displayName="DetermineComponentFrameRoot";var n=Object.getOwnPropertyDescriptor(l.DetermineComponentFrameRoot,"name");n&&n.configurable&&Object.defineProperty(l.DetermineComponentFrameRoot,"name",{value:"DetermineComponentFrameRoot"});var i=l.DetermineComponentFrameRoot(),u=i[0],c=i[1];if(u&&c){var s=u.split(`
`),m=c.split(`
`);for(n=l=0;l<s.length&&!s[l].includes("DetermineComponentFrameRoot");)l++;for(;n<m.length&&!m[n].includes("DetermineComponentFrameRoot");)n++;if(l===s.length||n===m.length)for(l=s.length-1,n=m.length-1;1<=l&&0<=n&&s[l]!==m[n];)n--;for(;1<=l&&0<=n;l--,n--)if(s[l]!==m[n]){if(l!==1||n!==1)do if(l--,n--,0>n||s[l]!==m[n]){var h=`
`+s[l].replace(" at new "," at ");return t.displayName&&h.includes("<anonymous>")&&(h=h.replace("<anonymous>",t.displayName)),h}while(1<=l&&0<=n);break}}}finally{zo=!1,Error.prepareStackTrace=a}return(a=t?t.displayName||t.name:"")?Ma(a):""}function u0(t,e){switch(t.tag){case 26:case 27:case 5:return Ma(t.type);case 16:return Ma("Lazy");case 13:return t.child!==e&&e!==null?Ma("Suspense Fallback"):Ma("Suspense");case 19:return Ma("SuspenseList");case 0:case 15:return Ro(t.type,!1);case 11:return Ro(t.type.render,!1);case 1:return Ro(t.type,!0);case 31:return Ma("Activity");default:return""}}function ed(t){try{var e="",a=null;do e+=u0(t,a),a=t,t=t.return;while(t);return e}catch(l){return`
Error generating stack: `+l.message+`
`+l.stack}}var fc=Object.prototype.hasOwnProperty,ar=xt.unstable_scheduleCallback,_o=xt.unstable_cancelCallback,o0=xt.unstable_shouldYield,c0=xt.unstable_requestPaint,Pt=xt.unstable_now,r0=xt.unstable_getCurrentPriorityLevel,Cf=xt.unstable_ImmediatePriority,Uf=xt.unstable_UserBlockingPriority,nu=xt.unstable_NormalPriority,s0=xt.unstable_LowPriority,Of=xt.unstable_IdlePriority,d0=xt.log,f0=xt.unstable_setDisableYieldValue,kn=null,$t=null;function ia(t){if(typeof d0=="function"&&f0(t),$t&&typeof $t.setStrictMode=="function")try{$t.setStrictMode(kn,t)}catch(e){}}var Wt=Math.clz32?Math.clz32:p0,m0=Math.log,g0=Math.LN2;function p0(t){return t>>>=0,t===0?32:31-(m0(t)/g0|0)|0}var Ei=256,Di=262144,Ai=4194304;function Ca(t){var e=t&42;if(e!==0)return e;switch(t&-t){case 1:return 1;case 2:return 2;case 4:return 4;case 8:return 8;case 16:return 16;case 32:return 32;case 64:return 64;case 128:return 128;case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:return t&261888;case 262144:case 524288:case 1048576:case 2097152:return t&3932160;case 4194304:case 8388608:case 16777216:case 33554432:return t&62914560;case 67108864:return 67108864;case 134217728:return 134217728;case 268435456:return 268435456;case 536870912:return 536870912;case 1073741824:return 0;default:return t}}function Mu(t,e,a){var l=t.pendingLanes;if(l===0)return 0;var n=0,i=t.suspendedLanes,u=t.pingedLanes;t=t.warmLanes;var c=l&134217727;return c!==0?(l=c&~i,l!==0?n=Ca(l):(u&=c,u!==0?n=Ca(u):a||(a=c&~t,a!==0&&(n=Ca(a))))):(c=l&~i,c!==0?n=Ca(c):u!==0?n=Ca(u):a||(a=l&~t,a!==0&&(n=Ca(a)))),n===0?0:e!==0&&e!==n&&(e&i)===0&&(i=n&-n,a=e&-e,i>=a||i===32&&(a&4194048)!==0)?e:n}function Xn(t,e){return(t.pendingLanes&~(t.suspendedLanes&~t.pingedLanes)&e)===0}function b0(t,e){switch(t){case 1:case 2:case 4:case 8:case 64:return e+250;case 16:case 32:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return e+5e3;case 4194304:case 8388608:case 16777216:case 33554432:return-1;case 67108864:case 134217728:case 268435456:case 536870912:case 1073741824:return-1;default:return-1}}function qf(){var t=Ai;return Ai<<=1,(Ai&62914560)===0&&(Ai=4194304),t}function Mo(t){for(var e=[],a=0;31>a;a++)e.push(t);return e}function Zn(t,e){t.pendingLanes|=e,e!==268435456&&(t.suspendedLanes=0,t.pingedLanes=0,t.warmLanes=0)}function y0(t,e,a,l,n,i){var u=t.pendingLanes;t.pendingLanes=a,t.suspendedLanes=0,t.pingedLanes=0,t.warmLanes=0,t.expiredLanes&=a,t.entangledLanes&=a,t.errorRecoveryDisabledLanes&=a,t.shellSuspendCounter=0;var c=t.entanglements,s=t.expirationTimes,m=t.hiddenUpdates;for(a=u&~a;0<a;){var h=31-Wt(a),v=1<<h;c[h]=0,s[h]=-1;var b=m[h];if(b!==null)for(m[h]=null,h=0;h<b.length;h++){var y=b[h];y!==null&&(y.lane&=-536870913)}a&=~v}l!==0&&Bf(t,l,0),i!==0&&n===0&&t.tag!==0&&(t.suspendedLanes|=i&~(u&~e))}function Bf(t,e,a){t.pendingLanes|=e,t.suspendedLanes&=~e;var l=31-Wt(e);t.entangledLanes|=e,t.entanglements[l]=t.entanglements[l]|1073741824|a&261930}function wf(t,e){var a=t.entangledLanes|=e;for(t=t.entanglements;a;){var l=31-Wt(a),n=1<<l;n&e|t[l]&e&&(t[l]|=e),a&=~n}}function Hf(t,e){var a=e&-e;return a=(a&42)!==0?1:lr(a),(a&(t.suspendedLanes|e))!==0?0:a}function lr(t){switch(t){case 2:t=1;break;case 8:t=4;break;case 32:t=16;break;case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:case 4194304:case 8388608:case 16777216:case 33554432:t=128;break;case 268435456:t=134217728;break;default:t=0}return t}function nr(t){return t&=-t,2<t?8<t?(t&134217727)!==0?32:268435456:8:2}function Yf(){var t=X.p;return t!==0?t:(t=window.event,t===void 0?32:op(t.type))}function ad(t,e){var a=X.p;try{return X.p=t,e()}finally{X.p=a}}var Ea=Math.random().toString(36).slice(2),At="__reactFiber$"+Ea,jt="__reactProps$"+Ea,Yl="__reactContainer$"+Ea,mc="__reactEvents$"+Ea,h0="__reactListeners$"+Ea,v0="__reactHandles$"+Ea,ld="__reactResources$"+Ea,Vn="__reactMarker$"+Ea;function ir(t){delete t[At],delete t[jt],delete t[mc],delete t[h0],delete t[v0]}function sl(t){var e=t[At];if(e)return e;for(var a=t.parentNode;a;){if(e=a[Yl]||a[At]){if(a=e.alternate,e.child!==null||a!==null&&a.child!==null)for(t=ff(t);t!==null;){if(a=t[At])return a;t=ff(t)}return e}t=a,a=t.parentNode}return null}function Gl(t){if(t=t[At]||t[Yl]){var e=t.tag;if(e===5||e===6||e===13||e===31||e===26||e===27||e===3)return t}return null}function fn(t){var e=t.tag;if(e===5||e===26||e===27||e===6)return t.stateNode;throw Error(N(33))}function xl(t){var e=t[ld];return e||(e=t[ld]={hoistableStyles:new Map,hoistableScripts:new Map}),e}function Nt(t){t[Vn]=!0}var Gf=new Set,Qf={};function Xa(t,e){Rl(t,e),Rl(t+"Capture",e)}function Rl(t,e){for(Qf[t]=e,t=0;t<e.length;t++)Gf.add(e[t])}var x0=RegExp("^[:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD][:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$"),nd={},id={};function S0(t){return fc.call(id,t)?!0:fc.call(nd,t)?!1:x0.test(t)?id[t]=!0:(nd[t]=!0,!1)}function Qi(t,e,a){if(S0(e))if(a===null)t.removeAttribute(e);else{switch(typeof a){case"undefined":case"function":case"symbol":t.removeAttribute(e);return;case"boolean":var l=e.toLowerCase().slice(0,5);if(l!=="data-"&&l!=="aria-"){t.removeAttribute(e);return}}t.setAttribute(e,""+a)}}function Ti(t,e,a){if(a===null)t.removeAttribute(e);else{switch(typeof a){case"undefined":case"function":case"symbol":case"boolean":t.removeAttribute(e);return}t.setAttribute(e,""+a)}}function Re(t,e,a,l){if(l===null)t.removeAttribute(a);else{switch(typeof l){case"undefined":case"function":case"symbol":case"boolean":t.removeAttribute(a);return}t.setAttributeNS(e,a,""+l)}}function le(t){switch(typeof t){case"bigint":case"boolean":case"number":case"string":case"undefined":return t;case"object":return t;default:return""}}function Lf(t){var e=t.type;return(t=t.nodeName)&&t.toLowerCase()==="input"&&(e==="checkbox"||e==="radio")}function N0(t,e,a){var l=Object.getOwnPropertyDescriptor(t.constructor.prototype,e);if(!t.hasOwnProperty(e)&&typeof l!="undefined"&&typeof l.get=="function"&&typeof l.set=="function"){var n=l.get,i=l.set;return Object.defineProperty(t,e,{configurable:!0,get:function(){return n.call(this)},set:function(u){a=""+u,i.call(this,u)}}),Object.defineProperty(t,e,{enumerable:l.enumerable}),{getValue:function(){return a},setValue:function(u){a=""+u},stopTracking:function(){t._valueTracker=null,delete t[e]}}}}function gc(t){if(!t._valueTracker){var e=Lf(t)?"checked":"value";t._valueTracker=N0(t,e,""+t[e])}}function jf(t){if(!t)return!1;var e=t._valueTracker;if(!e)return!0;var a=e.getValue(),l="";return t&&(l=Lf(t)?t.checked?"true":"false":t.value),t=l,t!==a?(e.setValue(t),!0):!1}function iu(t){if(t=t||(typeof document!="undefined"?document:void 0),typeof t=="undefined")return null;try{return t.activeElement||t.body}catch(e){return t.body}}var E0=/[\n"\\]/g;function ue(t){return t.replace(E0,function(e){return"\\"+e.charCodeAt(0).toString(16)+" "})}function pc(t,e,a,l,n,i,u,c){t.name="",u!=null&&typeof u!="function"&&typeof u!="symbol"&&typeof u!="boolean"?t.type=u:t.removeAttribute("type"),e!=null?u==="number"?(e===0&&t.value===""||t.value!=e)&&(t.value=""+le(e)):t.value!==""+le(e)&&(t.value=""+le(e)):u!=="submit"&&u!=="reset"||t.removeAttribute("value"),e!=null?bc(t,u,le(e)):a!=null?bc(t,u,le(a)):l!=null&&t.removeAttribute("value"),n==null&&i!=null&&(t.defaultChecked=!!i),n!=null&&(t.checked=n&&typeof n!="function"&&typeof n!="symbol"),c!=null&&typeof c!="function"&&typeof c!="symbol"&&typeof c!="boolean"?t.name=""+le(c):t.removeAttribute("name")}function kf(t,e,a,l,n,i,u,c){if(i!=null&&typeof i!="function"&&typeof i!="symbol"&&typeof i!="boolean"&&(t.type=i),e!=null||a!=null){if(!(i!=="submit"&&i!=="reset"||e!=null)){gc(t);return}a=a!=null?""+le(a):"",e=e!=null?""+le(e):a,c||e===t.value||(t.value=e),t.defaultValue=e}l=l!=null?l:n,l=typeof l!="function"&&typeof l!="symbol"&&!!l,t.checked=c?t.checked:!!l,t.defaultChecked=!!l,u!=null&&typeof u!="function"&&typeof u!="symbol"&&typeof u!="boolean"&&(t.name=u),gc(t)}function bc(t,e,a){e==="number"&&iu(t.ownerDocument)===t||t.defaultValue===""+a||(t.defaultValue=""+a)}function Sl(t,e,a,l){if(t=t.options,e){e={};for(var n=0;n<a.length;n++)e["$"+a[n]]=!0;for(a=0;a<t.length;a++)n=e.hasOwnProperty("$"+t[a].value),t[a].selected!==n&&(t[a].selected=n),n&&l&&(t[a].defaultSelected=!0)}else{for(a=""+le(a),e=null,n=0;n<t.length;n++){if(t[n].value===a){t[n].selected=!0,l&&(t[n].defaultSelected=!0);return}e!==null||t[n].disabled||(e=t[n])}e!==null&&(e.selected=!0)}}function Xf(t,e,a){if(e!=null&&(e=""+le(e),e!==t.value&&(t.value=e),a==null)){t.defaultValue!==e&&(t.defaultValue=e);return}t.defaultValue=a!=null?""+le(a):""}function Zf(t,e,a,l){if(e==null){if(l!=null){if(a!=null)throw Error(N(92));if(dn(l)){if(1<l.length)throw Error(N(93));l=l[0]}a=l}a==null&&(a=""),e=a}a=le(e),t.defaultValue=a,l=t.textContent,l===a&&l!==""&&l!==null&&(t.value=l),gc(t)}function _l(t,e){if(e){var a=t.firstChild;if(a&&a===t.lastChild&&a.nodeType===3){a.nodeValue=e;return}}t.textContent=e}var D0=new Set("animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink WebkitLineClamp".split(" "));function ud(t,e,a){var l=e.indexOf("--")===0;a==null||typeof a=="boolean"||a===""?l?t.setProperty(e,""):e==="float"?t.cssFloat="":t[e]="":l?t.setProperty(e,a):typeof a!="number"||a===0||D0.has(e)?e==="float"?t.cssFloat=a:t[e]=(""+a).trim():t[e]=a+"px"}function Vf(t,e,a){if(e!=null&&typeof e!="object")throw Error(N(62));if(t=t.style,a!=null){for(var l in a)!a.hasOwnProperty(l)||e!=null&&e.hasOwnProperty(l)||(l.indexOf("--")===0?t.setProperty(l,""):l==="float"?t.cssFloat="":t[l]="");for(var n in e)l=e[n],e.hasOwnProperty(n)&&a[n]!==l&&ud(t,n,l)}else for(var i in e)e.hasOwnProperty(i)&&ud(t,i,e[i])}function ur(t){if(t.indexOf("-")===-1)return!1;switch(t){case"annotation-xml":case"color-profile":case"font-face":case"font-face-src":case"font-face-uri":case"font-face-format":case"font-face-name":case"missing-glyph":return!1;default:return!0}}var A0=new Map([["acceptCharset","accept-charset"],["htmlFor","for"],["httpEquiv","http-equiv"],["crossOrigin","crossorigin"],["accentHeight","accent-height"],["alignmentBaseline","alignment-baseline"],["arabicForm","arabic-form"],["baselineShift","baseline-shift"],["capHeight","cap-height"],["clipPath","clip-path"],["clipRule","clip-rule"],["colorInterpolation","color-interpolation"],["colorInterpolationFilters","color-interpolation-filters"],["colorProfile","color-profile"],["colorRendering","color-rendering"],["dominantBaseline","dominant-baseline"],["enableBackground","enable-background"],["fillOpacity","fill-opacity"],["fillRule","fill-rule"],["floodColor","flood-color"],["floodOpacity","flood-opacity"],["fontFamily","font-family"],["fontSize","font-size"],["fontSizeAdjust","font-size-adjust"],["fontStretch","font-stretch"],["fontStyle","font-style"],["fontVariant","font-variant"],["fontWeight","font-weight"],["glyphName","glyph-name"],["glyphOrientationHorizontal","glyph-orientation-horizontal"],["glyphOrientationVertical","glyph-orientation-vertical"],["horizAdvX","horiz-adv-x"],["horizOriginX","horiz-origin-x"],["imageRendering","image-rendering"],["letterSpacing","letter-spacing"],["lightingColor","lighting-color"],["markerEnd","marker-end"],["markerMid","marker-mid"],["markerStart","marker-start"],["overlinePosition","overline-position"],["overlineThickness","overline-thickness"],["paintOrder","paint-order"],["panose-1","panose-1"],["pointerEvents","pointer-events"],["renderingIntent","rendering-intent"],["shapeRendering","shape-rendering"],["stopColor","stop-color"],["stopOpacity","stop-opacity"],["strikethroughPosition","strikethrough-position"],["strikethroughThickness","strikethrough-thickness"],["strokeDasharray","stroke-dasharray"],["strokeDashoffset","stroke-dashoffset"],["strokeLinecap","stroke-linecap"],["strokeLinejoin","stroke-linejoin"],["strokeMiterlimit","stroke-miterlimit"],["strokeOpacity","stroke-opacity"],["strokeWidth","stroke-width"],["textAnchor","text-anchor"],["textDecoration","text-decoration"],["textRendering","text-rendering"],["transformOrigin","transform-origin"],["underlinePosition","underline-position"],["underlineThickness","underline-thickness"],["unicodeBidi","unicode-bidi"],["unicodeRange","unicode-range"],["unitsPerEm","units-per-em"],["vAlphabetic","v-alphabetic"],["vHanging","v-hanging"],["vIdeographic","v-ideographic"],["vMathematical","v-mathematical"],["vectorEffect","vector-effect"],["vertAdvY","vert-adv-y"],["vertOriginX","vert-origin-x"],["vertOriginY","vert-origin-y"],["wordSpacing","word-spacing"],["writingMode","writing-mode"],["xmlnsXlink","xmlns:xlink"],["xHeight","x-height"]]),T0=/^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;function Li(t){return T0.test(""+t)?"javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')":t}function we(){}var yc=null;function or(t){return t=t.target||t.srcElement||window,t.correspondingUseElement&&(t=t.correspondingUseElement),t.nodeType===3?t.parentNode:t}var dl=null,Nl=null;function od(t){var e=Gl(t);if(e&&(t=e.stateNode)){var a=t[jt]||null;t:switch(t=e.stateNode,e.type){case"input":if(pc(t,a.value,a.defaultValue,a.defaultValue,a.checked,a.defaultChecked,a.type,a.name),e=a.name,a.type==="radio"&&e!=null){for(a=t;a.parentNode;)a=a.parentNode;for(a=a.querySelectorAll('input[name="'+ue(""+e)+'"][type="radio"]'),e=0;e<a.length;e++){var l=a[e];if(l!==t&&l.form===t.form){var n=l[jt]||null;if(!n)throw Error(N(90));pc(l,n.value,n.defaultValue,n.defaultValue,n.checked,n.defaultChecked,n.type,n.name)}}for(e=0;e<a.length;e++)l=a[e],l.form===t.form&&jf(l)}break t;case"textarea":Xf(t,a.value,a.defaultValue);break t;case"select":e=a.value,e!=null&&Sl(t,!!a.multiple,e,!1)}}}var Co=!1;function Kf(t,e,a){if(Co)return t(e,a);Co=!0;try{var l=t(e);return l}finally{if(Co=!1,(dl!==null||Nl!==null)&&(ju(),dl&&(e=dl,t=Nl,Nl=dl=null,od(e),t)))for(e=0;e<t.length;e++)od(t[e])}}function _n(t,e){var a=t.stateNode;if(a===null)return null;var l=a[jt]||null;if(l===null)return null;a=l[e];t:switch(e){case"onClick":case"onClickCapture":case"onDoubleClick":case"onDoubleClickCapture":case"onMouseDown":case"onMouseDownCapture":case"onMouseMove":case"onMouseMoveCapture":case"onMouseUp":case"onMouseUpCapture":case"onMouseEnter":(l=!l.disabled)||(t=t.type,l=!(t==="button"||t==="input"||t==="select"||t==="textarea")),t=!l;break t;default:t=!1}if(t)return null;if(a&&typeof a!="function")throw Error(N(231,e,typeof a));return a}var Le=!(typeof window=="undefined"||typeof window.document=="undefined"||typeof window.document.createElement=="undefined"),hc=!1;if(Le)try{ll={},Object.defineProperty(ll,"passive",{get:function(){hc=!0}}),window.addEventListener("test",ll,ll),window.removeEventListener("test",ll,ll)}catch(t){hc=!1}var ll,ua=null,cr=null,ji=null;function Jf(){if(ji)return ji;var t,e=cr,a=e.length,l,n="value"in ua?ua.value:ua.textContent,i=n.length;for(t=0;t<a&&e[t]===n[t];t++);var u=a-t;for(l=1;l<=u&&e[a-l]===n[i-l];l++);return ji=n.slice(t,1<l?1-l:void 0)}function ki(t){var e=t.keyCode;return"charCode"in t?(t=t.charCode,t===0&&e===13&&(t=13)):t=e,t===10&&(t=13),32<=t||t===13?t:0}function zi(){return!0}function cd(){return!1}function kt(t){function e(a,l,n,i,u){this._reactName=a,this._targetInst=n,this.type=l,this.nativeEvent=i,this.target=u,this.currentTarget=null;for(var c in t)t.hasOwnProperty(c)&&(a=t[c],this[c]=a?a(i):i[c]);return this.isDefaultPrevented=(i.defaultPrevented!=null?i.defaultPrevented:i.returnValue===!1)?zi:cd,this.isPropagationStopped=cd,this}return nt(e.prototype,{preventDefault:function(){this.defaultPrevented=!0;var a=this.nativeEvent;a&&(a.preventDefault?a.preventDefault():typeof a.returnValue!="unknown"&&(a.returnValue=!1),this.isDefaultPrevented=zi)},stopPropagation:function(){var a=this.nativeEvent;a&&(a.stopPropagation?a.stopPropagation():typeof a.cancelBubble!="unknown"&&(a.cancelBubble=!0),this.isPropagationStopped=zi)},persist:function(){},isPersistent:zi}),e}var Za={eventPhase:0,bubbles:0,cancelable:0,timeStamp:function(t){return t.timeStamp||Date.now()},defaultPrevented:0,isTrusted:0},Cu=kt(Za),Kn=nt({},Za,{view:0,detail:0}),z0=kt(Kn),Uo,Oo,ln,Uu=nt({},Kn,{screenX:0,screenY:0,clientX:0,clientY:0,pageX:0,pageY:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,getModifierState:rr,button:0,buttons:0,relatedTarget:function(t){return t.relatedTarget===void 0?t.fromElement===t.srcElement?t.toElement:t.fromElement:t.relatedTarget},movementX:function(t){return"movementX"in t?t.movementX:(t!==ln&&(ln&&t.type==="mousemove"?(Uo=t.screenX-ln.screenX,Oo=t.screenY-ln.screenY):Oo=Uo=0,ln=t),Uo)},movementY:function(t){return"movementY"in t?t.movementY:Oo}}),rd=kt(Uu),R0=nt({},Uu,{dataTransfer:0}),_0=kt(R0),M0=nt({},Kn,{relatedTarget:0}),qo=kt(M0),C0=nt({},Za,{animationName:0,elapsedTime:0,pseudoElement:0}),U0=kt(C0),O0=nt({},Za,{clipboardData:function(t){return"clipboardData"in t?t.clipboardData:window.clipboardData}}),q0=kt(O0),B0=nt({},Za,{data:0}),sd=kt(B0),w0={Esc:"Escape",Spacebar:" ",Left:"ArrowLeft",Up:"ArrowUp",Right:"ArrowRight",Down:"ArrowDown",Del:"Delete",Win:"OS",Menu:"ContextMenu",Apps:"ContextMenu",Scroll:"ScrollLock",MozPrintableKey:"Unidentified"},H0={8:"Backspace",9:"Tab",12:"Clear",13:"Enter",16:"Shift",17:"Control",18:"Alt",19:"Pause",20:"CapsLock",27:"Escape",32:" ",33:"PageUp",34:"PageDown",35:"End",36:"Home",37:"ArrowLeft",38:"ArrowUp",39:"ArrowRight",40:"ArrowDown",45:"Insert",46:"Delete",112:"F1",113:"F2",114:"F3",115:"F4",116:"F5",117:"F6",118:"F7",119:"F8",120:"F9",121:"F10",122:"F11",123:"F12",144:"NumLock",145:"ScrollLock",224:"Meta"},Y0={Alt:"altKey",Control:"ctrlKey",Meta:"metaKey",Shift:"shiftKey"};function G0(t){var e=this.nativeEvent;return e.getModifierState?e.getModifierState(t):(t=Y0[t])?!!e[t]:!1}function rr(){return G0}var Q0=nt({},Kn,{key:function(t){if(t.key){var e=w0[t.key]||t.key;if(e!=="Unidentified")return e}return t.type==="keypress"?(t=ki(t),t===13?"Enter":String.fromCharCode(t)):t.type==="keydown"||t.type==="keyup"?H0[t.keyCode]||"Unidentified":""},code:0,location:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,repeat:0,locale:0,getModifierState:rr,charCode:function(t){return t.type==="keypress"?ki(t):0},keyCode:function(t){return t.type==="keydown"||t.type==="keyup"?t.keyCode:0},which:function(t){return t.type==="keypress"?ki(t):t.type==="keydown"||t.type==="keyup"?t.keyCode:0}}),L0=kt(Q0),j0=nt({},Uu,{pointerId:0,width:0,height:0,pressure:0,tangentialPressure:0,tiltX:0,tiltY:0,twist:0,pointerType:0,isPrimary:0}),dd=kt(j0),k0=nt({},Kn,{touches:0,targetTouches:0,changedTouches:0,altKey:0,metaKey:0,ctrlKey:0,shiftKey:0,getModifierState:rr}),X0=kt(k0),Z0=nt({},Za,{propertyName:0,elapsedTime:0,pseudoElement:0}),V0=kt(Z0),K0=nt({},Uu,{deltaX:function(t){return"deltaX"in t?t.deltaX:"wheelDeltaX"in t?-t.wheelDeltaX:0},deltaY:function(t){return"deltaY"in t?t.deltaY:"wheelDeltaY"in t?-t.wheelDeltaY:"wheelDelta"in t?-t.wheelDelta:0},deltaZ:0,deltaMode:0}),J0=kt(K0),P0=nt({},Za,{newState:0,oldState:0}),$0=kt(P0),W0=[9,13,27,32],sr=Le&&"CompositionEvent"in window,pn=null;Le&&"documentMode"in document&&(pn=document.documentMode);var F0=Le&&"TextEvent"in window&&!pn,Pf=Le&&(!sr||pn&&8<pn&&11>=pn),fd=" ",md=!1;function $f(t,e){switch(t){case"keyup":return W0.indexOf(e.keyCode)!==-1;case"keydown":return e.keyCode!==229;case"keypress":case"mousedown":case"focusout":return!0;default:return!1}}function Wf(t){return t=t.detail,typeof t=="object"&&"data"in t?t.data:null}var fl=!1;function I0(t,e){switch(t){case"compositionend":return Wf(e);case"keypress":return e.which!==32?null:(md=!0,fd);case"textInput":return t=e.data,t===fd&&md?null:t;default:return null}}function ty(t,e){if(fl)return t==="compositionend"||!sr&&$f(t,e)?(t=Jf(),ji=cr=ua=null,fl=!1,t):null;switch(t){case"paste":return null;case"keypress":if(!(e.ctrlKey||e.altKey||e.metaKey)||e.ctrlKey&&e.altKey){if(e.char&&1<e.char.length)return e.char;if(e.which)return String.fromCharCode(e.which)}return null;case"compositionend":return Pf&&e.locale!=="ko"?null:e.data;default:return null}}var ey={color:!0,date:!0,datetime:!0,"datetime-local":!0,email:!0,month:!0,number:!0,password:!0,range:!0,search:!0,tel:!0,text:!0,time:!0,url:!0,week:!0};function gd(t){var e=t&&t.nodeName&&t.nodeName.toLowerCase();return e==="input"?!!ey[t.type]:e==="textarea"}function Ff(t,e,a,l){dl?Nl?Nl.push(l):Nl=[l]:dl=l,e=Eu(e,"onChange"),0<e.length&&(a=new Cu("onChange","change",null,a,l),t.push({event:a,listeners:e}))}var bn=null,Mn=null;function ay(t){Kg(t,0)}function Ou(t){var e=fn(t);if(jf(e))return t}function pd(t,e){if(t==="change")return e}var If=!1;Le&&(Le?(_i="oninput"in document,_i||(Bo=document.createElement("div"),Bo.setAttribute("oninput","return;"),_i=typeof Bo.oninput=="function"),Ri=_i):Ri=!1,If=Ri&&(!document.documentMode||9<document.documentMode));var Ri,_i,Bo;function bd(){bn&&(bn.detachEvent("onpropertychange",tm),Mn=bn=null)}function tm(t){if(t.propertyName==="value"&&Ou(Mn)){var e=[];Ff(e,Mn,t,or(t)),Kf(ay,e)}}function ly(t,e,a){t==="focusin"?(bd(),bn=e,Mn=a,bn.attachEvent("onpropertychange",tm)):t==="focusout"&&bd()}function ny(t){if(t==="selectionchange"||t==="keyup"||t==="keydown")return Ou(Mn)}function iy(t,e){if(t==="click")return Ou(e)}function uy(t,e){if(t==="input"||t==="change")return Ou(e)}function oy(t,e){return t===e&&(t!==0||1/t===1/e)||t!==t&&e!==e}var It=typeof Object.is=="function"?Object.is:oy;function Cn(t,e){if(It(t,e))return!0;if(typeof t!="object"||t===null||typeof e!="object"||e===null)return!1;var a=Object.keys(t),l=Object.keys(e);if(a.length!==l.length)return!1;for(l=0;l<a.length;l++){var n=a[l];if(!fc.call(e,n)||!It(t[n],e[n]))return!1}return!0}function yd(t){for(;t&&t.firstChild;)t=t.firstChild;return t}function hd(t,e){var a=yd(t);t=0;for(var l;a;){if(a.nodeType===3){if(l=t+a.textContent.length,t<=e&&l>=e)return{node:a,offset:e-t};t=l}t:{for(;a;){if(a.nextSibling){a=a.nextSibling;break t}a=a.parentNode}a=void 0}a=yd(a)}}function em(t,e){return t&&e?t===e?!0:t&&t.nodeType===3?!1:e&&e.nodeType===3?em(t,e.parentNode):"contains"in t?t.contains(e):t.compareDocumentPosition?!!(t.compareDocumentPosition(e)&16):!1:!1}function am(t){t=t!=null&&t.ownerDocument!=null&&t.ownerDocument.defaultView!=null?t.ownerDocument.defaultView:window;for(var e=iu(t.document);e instanceof t.HTMLIFrameElement;){try{var a=typeof e.contentWindow.location.href=="string"}catch(l){a=!1}if(a)t=e.contentWindow;else break;e=iu(t.document)}return e}function dr(t){var e=t&&t.nodeName&&t.nodeName.toLowerCase();return e&&(e==="input"&&(t.type==="text"||t.type==="search"||t.type==="tel"||t.type==="url"||t.type==="password")||e==="textarea"||t.contentEditable==="true")}var cy=Le&&"documentMode"in document&&11>=document.documentMode,ml=null,vc=null,yn=null,xc=!1;function vd(t,e,a){var l=a.window===a?a.document:a.nodeType===9?a:a.ownerDocument;xc||ml==null||ml!==iu(l)||(l=ml,"selectionStart"in l&&dr(l)?l={start:l.selectionStart,end:l.selectionEnd}:(l=(l.ownerDocument&&l.ownerDocument.defaultView||window).getSelection(),l={anchorNode:l.anchorNode,anchorOffset:l.anchorOffset,focusNode:l.focusNode,focusOffset:l.focusOffset}),yn&&Cn(yn,l)||(yn=l,l=Eu(vc,"onSelect"),0<l.length&&(e=new Cu("onSelect","select",null,e,a),t.push({event:e,listeners:l}),e.target=ml)))}function _a(t,e){var a={};return a[t.toLowerCase()]=e.toLowerCase(),a["Webkit"+t]="webkit"+e,a["Moz"+t]="moz"+e,a}var gl={animationend:_a("Animation","AnimationEnd"),animationiteration:_a("Animation","AnimationIteration"),animationstart:_a("Animation","AnimationStart"),transitionrun:_a("Transition","TransitionRun"),transitionstart:_a("Transition","TransitionStart"),transitioncancel:_a("Transition","TransitionCancel"),transitionend:_a("Transition","TransitionEnd")},wo={},lm={};Le&&(lm=document.createElement("div").style,"AnimationEvent"in window||(delete gl.animationend.animation,delete gl.animationiteration.animation,delete gl.animationstart.animation),"TransitionEvent"in window||delete gl.transitionend.transition);function Va(t){if(wo[t])return wo[t];if(!gl[t])return t;var e=gl[t],a;for(a in e)if(e.hasOwnProperty(a)&&a in lm)return wo[t]=e[a];return t}var nm=Va("animationend"),im=Va("animationiteration"),um=Va("animationstart"),ry=Va("transitionrun"),sy=Va("transitionstart"),dy=Va("transitioncancel"),om=Va("transitionend"),cm=new Map,Sc="abort auxClick beforeToggle cancel canPlay canPlayThrough click close contextMenu copy cut drag dragEnd dragEnter dragExit dragLeave dragOver dragStart drop durationChange emptied encrypted ended error gotPointerCapture input invalid keyDown keyPress keyUp load loadedData loadedMetadata loadStart lostPointerCapture mouseDown mouseMove mouseOut mouseOver mouseUp paste pause play playing pointerCancel pointerDown pointerMove pointerOut pointerOver pointerUp progress rateChange reset resize seeked seeking stalled submit suspend timeUpdate touchCancel touchEnd touchStart volumeChange scroll toggle touchMove waiting wheel".split(" ");Sc.push("scrollEnd");function be(t,e){cm.set(t,e),Xa(e,[t])}var uu=typeof reportError=="function"?reportError:function(t){if(typeof window=="object"&&typeof window.ErrorEvent=="function"){var e=new window.ErrorEvent("error",{bubbles:!0,cancelable:!0,message:typeof t=="object"&&t!==null&&typeof t.message=="string"?String(t.message):String(t),error:t});if(!window.dispatchEvent(e))return}else if(typeof process=="object"&&typeof process.emit=="function"){process.emit("uncaughtException",t);return}console.error(t)},ae=[],pl=0,fr=0;function qu(){for(var t=pl,e=fr=pl=0;e<t;){var a=ae[e];ae[e++]=null;var l=ae[e];ae[e++]=null;var n=ae[e];ae[e++]=null;var i=ae[e];if(ae[e++]=null,l!==null&&n!==null){var u=l.pending;u===null?n.next=n:(n.next=u.next,u.next=n),l.pending=n}i!==0&&rm(a,n,i)}}function Bu(t,e,a,l){ae[pl++]=t,ae[pl++]=e,ae[pl++]=a,ae[pl++]=l,fr|=l,t.lanes|=l,t=t.alternate,t!==null&&(t.lanes|=l)}function mr(t,e,a,l){return Bu(t,e,a,l),ou(t)}function Ka(t,e){return Bu(t,null,null,e),ou(t)}function rm(t,e,a){t.lanes|=a;var l=t.alternate;l!==null&&(l.lanes|=a);for(var n=!1,i=t.return;i!==null;)i.childLanes|=a,l=i.alternate,l!==null&&(l.childLanes|=a),i.tag===22&&(t=i.stateNode,t===null||t._visibility&1||(n=!0)),t=i,i=i.return;return t.tag===3?(i=t.stateNode,n&&e!==null&&(n=31-Wt(a),t=i.hiddenUpdates,l=t[n],l===null?t[n]=[e]:l.push(e),e.lane=a|536870912),i):null}function ou(t){if(50<Tn)throw Tn=0,jc=null,Error(N(185));for(var e=t.return;e!==null;)t=e,e=t.return;return t.tag===3?t.stateNode:null}var bl={};function fy(t,e,a,l){this.tag=t,this.key=a,this.sibling=this.child=this.return=this.stateNode=this.type=this.elementType=null,this.index=0,this.refCleanup=this.ref=null,this.pendingProps=e,this.dependencies=this.memoizedState=this.updateQueue=this.memoizedProps=null,this.mode=l,this.subtreeFlags=this.flags=0,this.deletions=null,this.childLanes=this.lanes=0,this.alternate=null}function Kt(t,e,a,l){return new fy(t,e,a,l)}function gr(t){return t=t.prototype,!(!t||!t.isReactComponent)}function Ye(t,e){var a=t.alternate;return a===null?(a=Kt(t.tag,e,t.key,t.mode),a.elementType=t.elementType,a.type=t.type,a.stateNode=t.stateNode,a.alternate=t,t.alternate=a):(a.pendingProps=e,a.type=t.type,a.flags=0,a.subtreeFlags=0,a.deletions=null),a.flags=t.flags&65011712,a.childLanes=t.childLanes,a.lanes=t.lanes,a.child=t.child,a.memoizedProps=t.memoizedProps,a.memoizedState=t.memoizedState,a.updateQueue=t.updateQueue,e=t.dependencies,a.dependencies=e===null?null:{lanes:e.lanes,firstContext:e.firstContext},a.sibling=t.sibling,a.index=t.index,a.ref=t.ref,a.refCleanup=t.refCleanup,a}function sm(t,e){t.flags&=65011714;var a=t.alternate;return a===null?(t.childLanes=0,t.lanes=e,t.child=null,t.subtreeFlags=0,t.memoizedProps=null,t.memoizedState=null,t.updateQueue=null,t.dependencies=null,t.stateNode=null):(t.childLanes=a.childLanes,t.lanes=a.lanes,t.child=a.child,t.subtreeFlags=0,t.deletions=null,t.memoizedProps=a.memoizedProps,t.memoizedState=a.memoizedState,t.updateQueue=a.updateQueue,t.type=a.type,e=a.dependencies,t.dependencies=e===null?null:{lanes:e.lanes,firstContext:e.firstContext}),t}function Xi(t,e,a,l,n,i){var u=0;if(l=t,typeof t=="function")gr(t)&&(u=1);else if(typeof t=="string")u=ph(t,a,Ee.current)?26:t==="html"||t==="head"||t==="body"?27:5;else t:switch(t){case cc:return t=Kt(31,a,e,n),t.elementType=cc,t.lanes=i,t;case cl:return Ba(a.children,n,i,e);case _f:u=8,n|=24;break;case ic:return t=Kt(12,a,e,n|2),t.elementType=ic,t.lanes=i,t;case uc:return t=Kt(13,a,e,n),t.elementType=uc,t.lanes=i,t;case oc:return t=Kt(19,a,e,n),t.elementType=oc,t.lanes=i,t;default:if(typeof t=="object"&&t!==null)switch(t.$$typeof){case Be:u=10;break t;case Mf:u=9;break t;case tr:u=11;break t;case er:u=14;break t;case Ie:u=16,l=null;break t}u=29,a=Error(N(130,t===null?"null":typeof t,"")),l=null}return e=Kt(u,a,e,n),e.elementType=t,e.type=l,e.lanes=i,e}function Ba(t,e,a,l){return t=Kt(7,t,l,e),t.lanes=a,t}function Ho(t,e,a){return t=Kt(6,t,null,e),t.lanes=a,t}function dm(t){var e=Kt(18,null,null,0);return e.stateNode=t,e}function Yo(t,e,a){return e=Kt(4,t.children!==null?t.children:[],t.key,e),e.lanes=a,e.stateNode={containerInfo:t.containerInfo,pendingChildren:null,implementation:t.implementation},e}var xd=new WeakMap;function oe(t,e){if(typeof t=="object"&&t!==null){var a=xd.get(t);return a!==void 0?a:(e={value:t,source:e,stack:ed(e)},xd.set(t,e),e)}return{value:t,source:e,stack:ed(e)}}var yl=[],hl=0,cu=null,Un=0,ne=[],ie=0,va=null,xe=1,Se="";function Oe(t,e){yl[hl++]=Un,yl[hl++]=cu,cu=t,Un=e}function fm(t,e,a){ne[ie++]=xe,ne[ie++]=Se,ne[ie++]=va,va=t;var l=xe;t=Se;var n=32-Wt(l)-1;l&=~(1<<n),a+=1;var i=32-Wt(e)+n;if(30<i){var u=n-n%5;i=(l&(1<<u)-1).toString(32),l>>=u,n-=u,xe=1<<32-Wt(e)+n|a<<n|l,Se=i+t}else xe=1<<i|a<<n|l,Se=t}function pr(t){t.return!==null&&(Oe(t,1),fm(t,1,0))}function br(t){for(;t===cu;)cu=yl[--hl],yl[hl]=null,Un=yl[--hl],yl[hl]=null;for(;t===va;)va=ne[--ie],ne[ie]=null,Se=ne[--ie],ne[ie]=null,xe=ne[--ie],ne[ie]=null}function mm(t,e){ne[ie++]=xe,ne[ie++]=Se,ne[ie++]=va,xe=e.id,Se=e.overflow,va=t}var Tt=null,lt=null,Q=!1,da=null,ce=!1,Nc=Error(N(519));function xa(t){var e=Error(N(418,1<arguments.length&&arguments[1]!==void 0&&arguments[1]?"text":"HTML",""));throw On(oe(e,t)),Nc}function Sd(t){var e=t.stateNode,a=t.type,l=t.memoizedProps;switch(e[At]=t,e[jt]=l,a){case"dialog":B("cancel",e),B("close",e);break;case"iframe":case"object":case"embed":B("load",e);break;case"video":case"audio":for(a=0;a<Hn.length;a++)B(Hn[a],e);break;case"source":B("error",e);break;case"img":case"image":case"link":B("error",e),B("load",e);break;case"details":B("toggle",e);break;case"input":B("invalid",e),kf(e,l.value,l.defaultValue,l.checked,l.defaultChecked,l.type,l.name,!0);break;case"select":B("invalid",e);break;case"textarea":B("invalid",e),Zf(e,l.value,l.defaultValue,l.children)}a=l.children,typeof a!="string"&&typeof a!="number"&&typeof a!="bigint"||e.textContent===""+a||l.suppressHydrationWarning===!0||Pg(e.textContent,a)?(l.popover!=null&&(B("beforetoggle",e),B("toggle",e)),l.onScroll!=null&&B("scroll",e),l.onScrollEnd!=null&&B("scrollend",e),l.onClick!=null&&(e.onclick=we),e=!0):e=!1,e||xa(t,!0)}function Nd(t){for(Tt=t.return;Tt;)switch(Tt.tag){case 5:case 31:case 13:ce=!1;return;case 27:case 3:ce=!0;return;default:Tt=Tt.return}}function nl(t){if(t!==Tt)return!1;if(!Q)return Nd(t),Q=!0,!1;var e=t.tag,a;if((a=e!==3&&e!==27)&&((a=e===5)&&(a=t.type,a=!(a!=="form"&&a!=="button")||Kc(t.type,t.memoizedProps)),a=!a),a&&lt&&xa(t),Nd(t),e===13){if(t=t.memoizedState,t=t!==null?t.dehydrated:null,!t)throw Error(N(317));lt=df(t)}else if(e===31){if(t=t.memoizedState,t=t!==null?t.dehydrated:null,!t)throw Error(N(317));lt=df(t)}else e===27?(e=lt,Da(t.type)?(t=Wc,Wc=null,lt=t):lt=e):lt=Tt?se(t.stateNode.nextSibling):null;return!0}function Ga(){lt=Tt=null,Q=!1}function Go(){var t=da;return t!==null&&(Qt===null?Qt=t:Qt.push.apply(Qt,t),da=null),t}function On(t){da===null?da=[t]:da.push(t)}var Ec=De(null),Ja=null,He=null;function ea(t,e,a){tt(Ec,e._currentValue),e._currentValue=a}function Ge(t){t._currentValue=Ec.current,Et(Ec)}function Dc(t,e,a){for(;t!==null;){var l=t.alternate;if((t.childLanes&e)!==e?(t.childLanes|=e,l!==null&&(l.childLanes|=e)):l!==null&&(l.childLanes&e)!==e&&(l.childLanes|=e),t===a)break;t=t.return}}function Ac(t,e,a,l){var n=t.child;for(n!==null&&(n.return=t);n!==null;){var i=n.dependencies;if(i!==null){var u=n.child;i=i.firstContext;t:for(;i!==null;){var c=i;i=n;for(var s=0;s<e.length;s++)if(c.context===e[s]){i.lanes|=a,c=i.alternate,c!==null&&(c.lanes|=a),Dc(i.return,a,t),l||(u=null);break t}i=c.next}}else if(n.tag===18){if(u=n.return,u===null)throw Error(N(341));u.lanes|=a,i=u.alternate,i!==null&&(i.lanes|=a),Dc(u,a,t),u=null}else u=n.child;if(u!==null)u.return=n;else for(u=n;u!==null;){if(u===t){u=null;break}if(n=u.sibling,n!==null){n.return=u.return,u=n;break}u=u.return}n=u}}function Ql(t,e,a,l){t=null;for(var n=e,i=!1;n!==null;){if(!i){if((n.flags&524288)!==0)i=!0;else if((n.flags&262144)!==0)break}if(n.tag===10){var u=n.alternate;if(u===null)throw Error(N(387));if(u=u.memoizedProps,u!==null){var c=n.type;It(n.pendingProps.value,u.value)||(t!==null?t.push(c):t=[c])}}else if(n===eu.current){if(u=n.alternate,u===null)throw Error(N(387));u.memoizedState.memoizedState!==n.memoizedState.memoizedState&&(t!==null?t.push(Gn):t=[Gn])}n=n.return}t!==null&&Ac(e,t,a,l),e.flags|=262144}function ru(t){for(t=t.firstContext;t!==null;){if(!It(t.context._currentValue,t.memoizedValue))return!0;t=t.next}return!1}function Qa(t){Ja=t,He=null,t=t.dependencies,t!==null&&(t.firstContext=null)}function zt(t){return gm(Ja,t)}function Mi(t,e){return Ja===null&&Qa(t),gm(t,e)}function gm(t,e){var a=e._currentValue;if(e={context:e,memoizedValue:a,next:null},He===null){if(t===null)throw Error(N(308));He=e,t.dependencies={lanes:0,firstContext:e},t.flags|=524288}else He=He.next=e;return a}var my=typeof AbortController!="undefined"?AbortController:function(){var t=[],e=this.signal={aborted:!1,addEventListener:function(a,l){t.push(l)}};this.abort=function(){e.aborted=!0,t.forEach(function(a){return a()})}},gy=xt.unstable_scheduleCallback,py=xt.unstable_NormalPriority,yt={$$typeof:Be,Consumer:null,Provider:null,_currentValue:null,_currentValue2:null,_threadCount:0};function yr(){return{controller:new my,data:new Map,refCount:0}}function Jn(t){t.refCount--,t.refCount===0&&gy(py,function(){t.controller.abort()})}var hn=null,Tc=0,Ml=0,El=null;function by(t,e){if(hn===null){var a=hn=[];Tc=0,Ml=jr(),El={status:"pending",value:void 0,then:function(l){a.push(l)}}}return Tc++,e.then(Ed,Ed),e}function Ed(){if(--Tc===0&&hn!==null){El!==null&&(El.status="fulfilled");var t=hn;hn=null,Ml=0,El=null;for(var e=0;e<t.length;e++)(0,t[e])()}}function yy(t,e){var a=[],l={status:"pending",value:null,reason:null,then:function(n){a.push(n)}};return t.then(function(){l.status="fulfilled",l.value=e;for(var n=0;n<a.length;n++)(0,a[n])(e)},function(n){for(l.status="rejected",l.reason=n,n=0;n<a.length;n++)(0,a[n])(void 0)}),l}var Dd=M.S;M.S=function(t,e){Rg=Pt(),typeof e=="object"&&e!==null&&typeof e.then=="function"&&by(t,e),Dd!==null&&Dd(t,e)};var wa=De(null);function hr(){var t=wa.current;return t!==null?t:I.pooledCache}function Zi(t,e){e===null?tt(wa,wa.current):tt(wa,e.pool)}function pm(){var t=hr();return t===null?null:{parent:yt._currentValue,pool:t}}var Ll=Error(N(460)),vr=Error(N(474)),wu=Error(N(542)),su={then:function(){}};function Ad(t){return t=t.status,t==="fulfilled"||t==="rejected"}function bm(t,e,a){switch(a=t[a],a===void 0?t.push(e):a!==e&&(e.then(we,we),e=a),e.status){case"fulfilled":return e.value;case"rejected":throw t=e.reason,zd(t),t;default:if(typeof e.status=="string")e.then(we,we);else{if(t=I,t!==null&&100<t.shellSuspendCounter)throw Error(N(482));t=e,t.status="pending",t.then(function(l){if(e.status==="pending"){var n=e;n.status="fulfilled",n.value=l}},function(l){if(e.status==="pending"){var n=e;n.status="rejected",n.reason=l}})}switch(e.status){case"fulfilled":return e.value;case"rejected":throw t=e.reason,zd(t),t}throw Ha=e,Ll}}function Ua(t){try{var e=t._init;return e(t._payload)}catch(a){throw a!==null&&typeof a=="object"&&typeof a.then=="function"?(Ha=a,Ll):a}}var Ha=null;function Td(){if(Ha===null)throw Error(N(459));var t=Ha;return Ha=null,t}function zd(t){if(t===Ll||t===wu)throw Error(N(483))}var Dl=null,qn=0;function Ci(t){var e=qn;return qn+=1,Dl===null&&(Dl=[]),bm(Dl,t,e)}function nn(t,e){e=e.props.ref,t.ref=e!==void 0?e:null}function Ui(t,e){throw e.$$typeof===l0?Error(N(525)):(t=Object.prototype.toString.call(e),Error(N(31,t==="[object Object]"?"object with keys {"+Object.keys(e).join(", ")+"}":t)))}function ym(t){function e(g,f){if(t){var p=g.deletions;p===null?(g.deletions=[f],g.flags|=16):p.push(f)}}function a(g,f){if(!t)return null;for(;f!==null;)e(g,f),f=f.sibling;return null}function l(g){for(var f=new Map;g!==null;)g.key!==null?f.set(g.key,g):f.set(g.index,g),g=g.sibling;return f}function n(g,f){return g=Ye(g,f),g.index=0,g.sibling=null,g}function i(g,f,p){return g.index=p,t?(p=g.alternate,p!==null?(p=p.index,p<f?(g.flags|=67108866,f):p):(g.flags|=67108866,f)):(g.flags|=1048576,f)}function u(g){return t&&g.alternate===null&&(g.flags|=67108866),g}function c(g,f,p,x){return f===null||f.tag!==6?(f=Ho(p,g.mode,x),f.return=g,f):(f=n(f,p),f.return=g,f)}function s(g,f,p,x){var R=p.type;return R===cl?h(g,f,p.props.children,x,p.key):f!==null&&(f.elementType===R||typeof R=="object"&&R!==null&&R.$$typeof===Ie&&Ua(R)===f.type)?(f=n(f,p.props),nn(f,p),f.return=g,f):(f=Xi(p.type,p.key,p.props,null,g.mode,x),nn(f,p),f.return=g,f)}function m(g,f,p,x){return f===null||f.tag!==4||f.stateNode.containerInfo!==p.containerInfo||f.stateNode.implementation!==p.implementation?(f=Yo(p,g.mode,x),f.return=g,f):(f=n(f,p.children||[]),f.return=g,f)}function h(g,f,p,x,R){return f===null||f.tag!==7?(f=Ba(p,g.mode,x,R),f.return=g,f):(f=n(f,p),f.return=g,f)}function v(g,f,p){if(typeof f=="string"&&f!==""||typeof f=="number"||typeof f=="bigint")return f=Ho(""+f,g.mode,p),f.return=g,f;if(typeof f=="object"&&f!==null){switch(f.$$typeof){case Ni:return p=Xi(f.type,f.key,f.props,null,g.mode,p),nn(p,f),p.return=g,p;case sn:return f=Yo(f,g.mode,p),f.return=g,f;case Ie:return f=Ua(f),v(g,f,p)}if(dn(f)||an(f))return f=Ba(f,g.mode,p,null),f.return=g,f;if(typeof f.then=="function")return v(g,Ci(f),p);if(f.$$typeof===Be)return v(g,Mi(g,f),p);Ui(g,f)}return null}function b(g,f,p,x){var R=f!==null?f.key:null;if(typeof p=="string"&&p!==""||typeof p=="number"||typeof p=="bigint")return R!==null?null:c(g,f,""+p,x);if(typeof p=="object"&&p!==null){switch(p.$$typeof){case Ni:return p.key===R?s(g,f,p,x):null;case sn:return p.key===R?m(g,f,p,x):null;case Ie:return p=Ua(p),b(g,f,p,x)}if(dn(p)||an(p))return R!==null?null:h(g,f,p,x,null);if(typeof p.then=="function")return b(g,f,Ci(p),x);if(p.$$typeof===Be)return b(g,f,Mi(g,p),x);Ui(g,p)}return null}function y(g,f,p,x,R){if(typeof x=="string"&&x!==""||typeof x=="number"||typeof x=="bigint")return g=g.get(p)||null,c(f,g,""+x,R);if(typeof x=="object"&&x!==null){switch(x.$$typeof){case Ni:return g=g.get(x.key===null?p:x.key)||null,s(f,g,x,R);case sn:return g=g.get(x.key===null?p:x.key)||null,m(f,g,x,R);case Ie:return x=Ua(x),y(g,f,p,x,R)}if(dn(x)||an(x))return g=g.get(p)||null,h(f,g,x,R,null);if(typeof x.then=="function")return y(g,f,p,Ci(x),R);if(x.$$typeof===Be)return y(g,f,p,Mi(f,x),R);Ui(f,x)}return null}function A(g,f,p,x){for(var R=null,H=null,T=f,C=f=0,q=null;T!==null&&C<p.length;C++){T.index>C?(q=T,T=null):q=T.sibling;var Y=b(g,T,p[C],x);if(Y===null){T===null&&(T=q);break}t&&T&&Y.alternate===null&&e(g,T),f=i(Y,f,C),H===null?R=Y:H.sibling=Y,H=Y,T=q}if(C===p.length)return a(g,T),Q&&Oe(g,C),R;if(T===null){for(;C<p.length;C++)T=v(g,p[C],x),T!==null&&(f=i(T,f,C),H===null?R=T:H.sibling=T,H=T);return Q&&Oe(g,C),R}for(T=l(T);C<p.length;C++)q=y(T,g,C,p[C],x),q!==null&&(t&&q.alternate!==null&&T.delete(q.key===null?C:q.key),f=i(q,f,C),H===null?R=q:H.sibling=q,H=q);return t&&T.forEach(function(Z){return e(g,Z)}),Q&&Oe(g,C),R}function _(g,f,p,x){if(p==null)throw Error(N(151));for(var R=null,H=null,T=f,C=f=0,q=null,Y=p.next();T!==null&&!Y.done;C++,Y=p.next()){T.index>C?(q=T,T=null):q=T.sibling;var Z=b(g,T,Y.value,x);if(Z===null){T===null&&(T=q);break}t&&T&&Z.alternate===null&&e(g,T),f=i(Z,f,C),H===null?R=Z:H.sibling=Z,H=Z,T=q}if(Y.done)return a(g,T),Q&&Oe(g,C),R;if(T===null){for(;!Y.done;C++,Y=p.next())Y=v(g,Y.value,x),Y!==null&&(f=i(Y,f,C),H===null?R=Y:H.sibling=Y,H=Y);return Q&&Oe(g,C),R}for(T=l(T);!Y.done;C++,Y=p.next())Y=y(T,g,C,Y.value,x),Y!==null&&(t&&Y.alternate!==null&&T.delete(Y.key===null?C:Y.key),f=i(Y,f,C),H===null?R=Y:H.sibling=Y,H=Y);return t&&T.forEach(function(Pa){return e(g,Pa)}),Q&&Oe(g,C),R}function L(g,f,p,x){if(typeof p=="object"&&p!==null&&p.type===cl&&p.key===null&&(p=p.props.children),typeof p=="object"&&p!==null){switch(p.$$typeof){case Ni:t:{for(var R=p.key;f!==null;){if(f.key===R){if(R=p.type,R===cl){if(f.tag===7){a(g,f.sibling),x=n(f,p.props.children),x.return=g,g=x;break t}}else if(f.elementType===R||typeof R=="object"&&R!==null&&R.$$typeof===Ie&&Ua(R)===f.type){a(g,f.sibling),x=n(f,p.props),nn(x,p),x.return=g,g=x;break t}a(g,f);break}else e(g,f);f=f.sibling}p.type===cl?(x=Ba(p.props.children,g.mode,x,p.key),x.return=g,g=x):(x=Xi(p.type,p.key,p.props,null,g.mode,x),nn(x,p),x.return=g,g=x)}return u(g);case sn:t:{for(R=p.key;f!==null;){if(f.key===R)if(f.tag===4&&f.stateNode.containerInfo===p.containerInfo&&f.stateNode.implementation===p.implementation){a(g,f.sibling),x=n(f,p.children||[]),x.return=g,g=x;break t}else{a(g,f);break}else e(g,f);f=f.sibling}x=Yo(p,g.mode,x),x.return=g,g=x}return u(g);case Ie:return p=Ua(p),L(g,f,p,x)}if(dn(p))return A(g,f,p,x);if(an(p)){if(R=an(p),typeof R!="function")throw Error(N(150));return p=R.call(p),_(g,f,p,x)}if(typeof p.then=="function")return L(g,f,Ci(p),x);if(p.$$typeof===Be)return L(g,f,Mi(g,p),x);Ui(g,p)}return typeof p=="string"&&p!==""||typeof p=="number"||typeof p=="bigint"?(p=""+p,f!==null&&f.tag===6?(a(g,f.sibling),x=n(f,p),x.return=g,g=x):(a(g,f),x=Ho(p,g.mode,x),x.return=g,g=x),u(g)):a(g,f)}return function(g,f,p,x){try{qn=0;var R=L(g,f,p,x);return Dl=null,R}catch(T){if(T===Ll||T===wu)throw T;var H=Kt(29,T,null,g.mode);return H.lanes=x,H.return=g,H}}}var La=ym(!0),hm=ym(!1),ta=!1;function xr(t){t.updateQueue={baseState:t.memoizedState,firstBaseUpdate:null,lastBaseUpdate:null,shared:{pending:null,lanes:0,hiddenCallbacks:null},callbacks:null}}function zc(t,e){t=t.updateQueue,e.updateQueue===t&&(e.updateQueue={baseState:t.baseState,firstBaseUpdate:t.firstBaseUpdate,lastBaseUpdate:t.lastBaseUpdate,shared:t.shared,callbacks:null})}function fa(t){return{lane:t,tag:0,payload:null,callback:null,next:null}}function ma(t,e,a){var l=t.updateQueue;if(l===null)return null;if(l=l.shared,(k&2)!==0){var n=l.pending;return n===null?e.next=e:(e.next=n.next,n.next=e),l.pending=e,e=ou(t),rm(t,null,a),e}return Bu(t,l,e,a),ou(t)}function vn(t,e,a){if(e=e.updateQueue,e!==null&&(e=e.shared,(a&4194048)!==0)){var l=e.lanes;l&=t.pendingLanes,a|=l,e.lanes=a,wf(t,a)}}function Qo(t,e){var a=t.updateQueue,l=t.alternate;if(l!==null&&(l=l.updateQueue,a===l)){var n=null,i=null;if(a=a.firstBaseUpdate,a!==null){do{var u={lane:a.lane,tag:a.tag,payload:a.payload,callback:null,next:null};i===null?n=i=u:i=i.next=u,a=a.next}while(a!==null);i===null?n=i=e:i=i.next=e}else n=i=e;a={baseState:l.baseState,firstBaseUpdate:n,lastBaseUpdate:i,shared:l.shared,callbacks:l.callbacks},t.updateQueue=a;return}t=a.lastBaseUpdate,t===null?a.firstBaseUpdate=e:t.next=e,a.lastBaseUpdate=e}var Rc=!1;function xn(){if(Rc){var t=El;if(t!==null)throw t}}function Sn(t,e,a,l){Rc=!1;var n=t.updateQueue;ta=!1;var i=n.firstBaseUpdate,u=n.lastBaseUpdate,c=n.shared.pending;if(c!==null){n.shared.pending=null;var s=c,m=s.next;s.next=null,u===null?i=m:u.next=m,u=s;var h=t.alternate;h!==null&&(h=h.updateQueue,c=h.lastBaseUpdate,c!==u&&(c===null?h.firstBaseUpdate=m:c.next=m,h.lastBaseUpdate=s))}if(i!==null){var v=n.baseState;u=0,h=m=s=null,c=i;do{var b=c.lane&-536870913,y=b!==c.lane;if(y?(G&b)===b:(l&b)===b){b!==0&&b===Ml&&(Rc=!0),h!==null&&(h=h.next={lane:0,tag:c.tag,payload:c.payload,callback:null,next:null});t:{var A=t,_=c;b=e;var L=a;switch(_.tag){case 1:if(A=_.payload,typeof A=="function"){v=A.call(L,v,b);break t}v=A;break t;case 3:A.flags=A.flags&-65537|128;case 0:if(A=_.payload,b=typeof A=="function"?A.call(L,v,b):A,b==null)break t;v=nt({},v,b);break t;case 2:ta=!0}}b=c.callback,b!==null&&(t.flags|=64,y&&(t.flags|=8192),y=n.callbacks,y===null?n.callbacks=[b]:y.push(b))}else y={lane:b,tag:c.tag,payload:c.payload,callback:c.callback,next:null},h===null?(m=h=y,s=v):h=h.next=y,u|=b;if(c=c.next,c===null){if(c=n.shared.pending,c===null)break;y=c,c=y.next,y.next=null,n.lastBaseUpdate=y,n.shared.pending=null}}while(!0);h===null&&(s=v),n.baseState=s,n.firstBaseUpdate=m,n.lastBaseUpdate=h,i===null&&(n.shared.lanes=0),Na|=u,t.lanes=u,t.memoizedState=v}}function vm(t,e){if(typeof t!="function")throw Error(N(191,t));t.call(e)}function xm(t,e){var a=t.callbacks;if(a!==null)for(t.callbacks=null,t=0;t<a.length;t++)vm(a[t],e)}var Cl=De(null),du=De(0);function Rd(t,e){t=Ze,tt(du,t),tt(Cl,e),Ze=t|e.baseLanes}function _c(){tt(du,Ze),tt(Cl,Cl.current)}function Sr(){Ze=du.current,Et(Cl),Et(du)}var te=De(null),re=null;function aa(t){var e=t.alternate;tt(ft,ft.current&1),tt(te,t),re===null&&(e===null||Cl.current!==null||e.memoizedState!==null)&&(re=t)}function Mc(t){tt(ft,ft.current),tt(te,t),re===null&&(re=t)}function Sm(t){t.tag===22?(tt(ft,ft.current),tt(te,t),re===null&&(re=t)):la(t)}function la(){tt(ft,ft.current),tt(te,te.current)}function Vt(t){Et(te),re===t&&(re=null),Et(ft)}var ft=De(0);function fu(t){for(var e=t;e!==null;){if(e.tag===13){var a=e.memoizedState;if(a!==null&&(a=a.dehydrated,a===null||Pc(a)||$c(a)))return e}else if(e.tag===19&&(e.memoizedProps.revealOrder==="forwards"||e.memoizedProps.revealOrder==="backwards"||e.memoizedProps.revealOrder==="unstable_legacy-backwards"||e.memoizedProps.revealOrder==="together")){if((e.flags&128)!==0)return e}else if(e.child!==null){e.child.return=e,e=e.child;continue}if(e===t)break;for(;e.sibling===null;){if(e.return===null||e.return===t)return null;e=e.return}e.sibling.return=e.return,e=e.sibling}return null}var je=0,O=null,$=null,pt=null,mu=!1,Al=!1,ja=!1,gu=0,Bn=0,Tl=null,hy=0;function st(){throw Error(N(321))}function Nr(t,e){if(e===null)return!1;for(var a=0;a<e.length&&a<t.length;a++)if(!It(t[a],e[a]))return!1;return!0}function Er(t,e,a,l,n,i){return je=i,O=e,e.memoizedState=null,e.updateQueue=null,e.lanes=0,M.H=t===null||t.memoizedState===null?Fm:qr,ja=!1,i=a(l,n),ja=!1,Al&&(i=Em(e,a,l,n)),Nm(t),i}function Nm(t){M.H=wn;var e=$!==null&&$.next!==null;if(je=0,pt=$=O=null,mu=!1,Bn=0,Tl=null,e)throw Error(N(300));t===null||ht||(t=t.dependencies,t!==null&&ru(t)&&(ht=!0))}function Em(t,e,a,l){O=t;var n=0;do{if(Al&&(Tl=null),Bn=0,Al=!1,25<=n)throw Error(N(301));if(n+=1,pt=$=null,t.updateQueue!=null){var i=t.updateQueue;i.lastEffect=null,i.events=null,i.stores=null,i.memoCache!=null&&(i.memoCache.index=0)}M.H=Im,i=e(a,l)}while(Al);return i}function vy(){var t=M.H,e=t.useState()[0];return e=typeof e.then=="function"?Pn(e):e,t=t.useState()[0],($!==null?$.memoizedState:null)!==t&&(O.flags|=1024),e}function Dr(){var t=gu!==0;return gu=0,t}function Ar(t,e,a){e.updateQueue=t.updateQueue,e.flags&=-2053,t.lanes&=~a}function Tr(t){if(mu){for(t=t.memoizedState;t!==null;){var e=t.queue;e!==null&&(e.pending=null),t=t.next}mu=!1}je=0,pt=$=O=null,Al=!1,Bn=gu=0,Tl=null}function Ot(){var t={memoizedState:null,baseState:null,baseQueue:null,queue:null,next:null};return pt===null?O.memoizedState=pt=t:pt=pt.next=t,pt}function mt(){if($===null){var t=O.alternate;t=t!==null?t.memoizedState:null}else t=$.next;var e=pt===null?O.memoizedState:pt.next;if(e!==null)pt=e,$=t;else{if(t===null)throw O.alternate===null?Error(N(467)):Error(N(310));$=t,t={memoizedState:$.memoizedState,baseState:$.baseState,baseQueue:$.baseQueue,queue:$.queue,next:null},pt===null?O.memoizedState=pt=t:pt=pt.next=t}return pt}function Hu(){return{lastEffect:null,events:null,stores:null,memoCache:null}}function Pn(t){var e=Bn;return Bn+=1,Tl===null&&(Tl=[]),t=bm(Tl,t,e),e=O,(pt===null?e.memoizedState:pt.next)===null&&(e=e.alternate,M.H=e===null||e.memoizedState===null?Fm:qr),t}function Yu(t){if(t!==null&&typeof t=="object"){if(typeof t.then=="function")return Pn(t);if(t.$$typeof===Be)return zt(t)}throw Error(N(438,String(t)))}function zr(t){var e=null,a=O.updateQueue;if(a!==null&&(e=a.memoCache),e==null){var l=O.alternate;l!==null&&(l=l.updateQueue,l!==null&&(l=l.memoCache,l!=null&&(e={data:l.data.map(function(n){return n.slice()}),index:0})))}if(e==null&&(e={data:[],index:0}),a===null&&(a=Hu(),O.updateQueue=a),a.memoCache=e,a=e.data[e.index],a===void 0)for(a=e.data[e.index]=Array(t),l=0;l<t;l++)a[l]=n0;return e.index++,a}function ke(t,e){return typeof e=="function"?e(t):e}function Vi(t){var e=mt();return Rr(e,$,t)}function Rr(t,e,a){var l=t.queue;if(l===null)throw Error(N(311));l.lastRenderedReducer=a;var n=t.baseQueue,i=l.pending;if(i!==null){if(n!==null){var u=n.next;n.next=i.next,i.next=u}e.baseQueue=n=i,l.pending=null}if(i=t.baseState,n===null)t.memoizedState=i;else{e=n.next;var c=u=null,s=null,m=e,h=!1;do{var v=m.lane&-536870913;if(v!==m.lane?(G&v)===v:(je&v)===v){var b=m.revertLane;if(b===0)s!==null&&(s=s.next={lane:0,revertLane:0,gesture:null,action:m.action,hasEagerState:m.hasEagerState,eagerState:m.eagerState,next:null}),v===Ml&&(h=!0);else if((je&b)===b){m=m.next,b===Ml&&(h=!0);continue}else v={lane:0,revertLane:m.revertLane,gesture:null,action:m.action,hasEagerState:m.hasEagerState,eagerState:m.eagerState,next:null},s===null?(c=s=v,u=i):s=s.next=v,O.lanes|=b,Na|=b;v=m.action,ja&&a(i,v),i=m.hasEagerState?m.eagerState:a(i,v)}else b={lane:v,revertLane:m.revertLane,gesture:m.gesture,action:m.action,hasEagerState:m.hasEagerState,eagerState:m.eagerState,next:null},s===null?(c=s=b,u=i):s=s.next=b,O.lanes|=v,Na|=v;m=m.next}while(m!==null&&m!==e);if(s===null?u=i:s.next=c,!It(i,t.memoizedState)&&(ht=!0,h&&(a=El,a!==null)))throw a;t.memoizedState=i,t.baseState=u,t.baseQueue=s,l.lastRenderedState=i}return n===null&&(l.lanes=0),[t.memoizedState,l.dispatch]}function Lo(t){var e=mt(),a=e.queue;if(a===null)throw Error(N(311));a.lastRenderedReducer=t;var l=a.dispatch,n=a.pending,i=e.memoizedState;if(n!==null){a.pending=null;var u=n=n.next;do i=t(i,u.action),u=u.next;while(u!==n);It(i,e.memoizedState)||(ht=!0),e.memoizedState=i,e.baseQueue===null&&(e.baseState=i),a.lastRenderedState=i}return[i,l]}function Dm(t,e,a){var l=O,n=mt(),i=Q;if(i){if(a===void 0)throw Error(N(407));a=a()}else a=e();var u=!It(($||n).memoizedState,a);if(u&&(n.memoizedState=a,ht=!0),n=n.queue,_r(zm.bind(null,l,n,t),[t]),n.getSnapshot!==e||u||pt!==null&&pt.memoizedState.tag&1){if(l.flags|=2048,Ul(9,{destroy:void 0},Tm.bind(null,l,n,a,e),null),I===null)throw Error(N(349));i||(je&127)!==0||Am(l,e,a)}return a}function Am(t,e,a){t.flags|=16384,t={getSnapshot:e,value:a},e=O.updateQueue,e===null?(e=Hu(),O.updateQueue=e,e.stores=[t]):(a=e.stores,a===null?e.stores=[t]:a.push(t))}function Tm(t,e,a,l){e.value=a,e.getSnapshot=l,Rm(e)&&_m(t)}function zm(t,e,a){return a(function(){Rm(e)&&_m(t)})}function Rm(t){var e=t.getSnapshot;t=t.value;try{var a=e();return!It(t,a)}catch(l){return!0}}function _m(t){var e=Ka(t,2);e!==null&&Lt(e,t,2)}function Cc(t){var e=Ot();if(typeof t=="function"){var a=t;if(t=a(),ja){ia(!0);try{a()}finally{ia(!1)}}}return e.memoizedState=e.baseState=t,e.queue={pending:null,lanes:0,dispatch:null,lastRenderedReducer:ke,lastRenderedState:t},e}function Mm(t,e,a,l){return t.baseState=a,Rr(t,$,typeof l=="function"?l:ke)}function xy(t,e,a,l,n){if(Qu(t))throw Error(N(485));if(t=e.action,t!==null){var i={payload:n,action:t,next:null,isTransition:!0,status:"pending",value:null,reason:null,listeners:[],then:function(u){i.listeners.push(u)}};M.T!==null?a(!0):i.isTransition=!1,l(i),a=e.pending,a===null?(i.next=e.pending=i,Cm(e,i)):(i.next=a.next,e.pending=a.next=i)}}function Cm(t,e){var a=e.action,l=e.payload,n=t.state;if(e.isTransition){var i=M.T,u={};M.T=u;try{var c=a(n,l),s=M.S;s!==null&&s(u,c),_d(t,e,c)}catch(m){Uc(t,e,m)}finally{i!==null&&u.types!==null&&(i.types=u.types),M.T=i}}else try{i=a(n,l),_d(t,e,i)}catch(m){Uc(t,e,m)}}function _d(t,e,a){a!==null&&typeof a=="object"&&typeof a.then=="function"?a.then(function(l){Md(t,e,l)},function(l){return Uc(t,e,l)}):Md(t,e,a)}function Md(t,e,a){e.status="fulfilled",e.value=a,Um(e),t.state=a,e=t.pending,e!==null&&(a=e.next,a===e?t.pending=null:(a=a.next,e.next=a,Cm(t,a)))}function Uc(t,e,a){var l=t.pending;if(t.pending=null,l!==null){l=l.next;do e.status="rejected",e.reason=a,Um(e),e=e.next;while(e!==l)}t.action=null}function Um(t){t=t.listeners;for(var e=0;e<t.length;e++)(0,t[e])()}function Om(t,e){return e}function Cd(t,e){if(Q){var a=I.formState;if(a!==null){t:{var l=O;if(Q){if(lt){e:{for(var n=lt,i=ce;n.nodeType!==8;){if(!i){n=null;break e}if(n=se(n.nextSibling),n===null){n=null;break e}}i=n.data,n=i==="F!"||i==="F"?n:null}if(n){lt=se(n.nextSibling),l=n.data==="F!";break t}}xa(l)}l=!1}l&&(e=a[0])}}return a=Ot(),a.memoizedState=a.baseState=e,l={pending:null,lanes:0,dispatch:null,lastRenderedReducer:Om,lastRenderedState:e},a.queue=l,a=Pm.bind(null,O,l),l.dispatch=a,l=Cc(!1),i=Or.bind(null,O,!1,l.queue),l=Ot(),n={state:e,dispatch:null,action:t,pending:null},l.queue=n,a=xy.bind(null,O,n,i,a),n.dispatch=a,l.memoizedState=t,[e,a,!1]}function Ud(t){var e=mt();return qm(e,$,t)}function qm(t,e,a){if(e=Rr(t,e,Om)[0],t=Vi(ke)[0],typeof e=="object"&&e!==null&&typeof e.then=="function")try{var l=Pn(e)}catch(u){throw u===Ll?wu:u}else l=e;e=mt();var n=e.queue,i=n.dispatch;return a!==e.memoizedState&&(O.flags|=2048,Ul(9,{destroy:void 0},Sy.bind(null,n,a),null)),[l,i,t]}function Sy(t,e){t.action=e}function Od(t){var e=mt(),a=$;if(a!==null)return qm(e,a,t);mt(),e=e.memoizedState,a=mt();var l=a.queue.dispatch;return a.memoizedState=t,[e,l,!1]}function Ul(t,e,a,l){return t={tag:t,create:a,deps:l,inst:e,next:null},e=O.updateQueue,e===null&&(e=Hu(),O.updateQueue=e),a=e.lastEffect,a===null?e.lastEffect=t.next=t:(l=a.next,a.next=t,t.next=l,e.lastEffect=t),t}function Bm(){return mt().memoizedState}function Ki(t,e,a,l){var n=Ot();O.flags|=t,n.memoizedState=Ul(1|e,{destroy:void 0},a,l===void 0?null:l)}function Gu(t,e,a,l){var n=mt();l=l===void 0?null:l;var i=n.memoizedState.inst;$!==null&&l!==null&&Nr(l,$.memoizedState.deps)?n.memoizedState=Ul(e,i,a,l):(O.flags|=t,n.memoizedState=Ul(1|e,i,a,l))}function qd(t,e){Ki(8390656,8,t,e)}function _r(t,e){Gu(2048,8,t,e)}function Ny(t){O.flags|=4;var e=O.updateQueue;if(e===null)e=Hu(),O.updateQueue=e,e.events=[t];else{var a=e.events;a===null?e.events=[t]:a.push(t)}}function wm(t){var e=mt().memoizedState;return Ny({ref:e,nextImpl:t}),function(){if((k&2)!==0)throw Error(N(440));return e.impl.apply(void 0,arguments)}}function Hm(t,e){return Gu(4,2,t,e)}function Ym(t,e){return Gu(4,4,t,e)}function Gm(t,e){if(typeof e=="function"){t=t();var a=e(t);return function(){typeof a=="function"?a():e(null)}}if(e!=null)return t=t(),e.current=t,function(){e.current=null}}function Qm(t,e,a){a=a!=null?a.concat([t]):null,Gu(4,4,Gm.bind(null,e,t),a)}function Mr(){}function Lm(t,e){var a=mt();e=e===void 0?null:e;var l=a.memoizedState;return e!==null&&Nr(e,l[1])?l[0]:(a.memoizedState=[t,e],t)}function jm(t,e){var a=mt();e=e===void 0?null:e;var l=a.memoizedState;if(e!==null&&Nr(e,l[1]))return l[0];if(l=t(),ja){ia(!0);try{t()}finally{ia(!1)}}return a.memoizedState=[l,e],l}function Cr(t,e,a){return a===void 0||(je&1073741824)!==0&&(G&261930)===0?t.memoizedState=e:(t.memoizedState=a,t=Mg(),O.lanes|=t,Na|=t,a)}function km(t,e,a,l){return It(a,e)?a:Cl.current!==null?(t=Cr(t,a,l),It(t,e)||(ht=!0),t):(je&42)===0||(je&1073741824)!==0&&(G&261930)===0?(ht=!0,t.memoizedState=a):(t=Mg(),O.lanes|=t,Na|=t,e)}function Xm(t,e,a,l,n){var i=X.p;X.p=i!==0&&8>i?i:8;var u=M.T,c={};M.T=c,Or(t,!1,e,a);try{var s=n(),m=M.S;if(m!==null&&m(c,s),s!==null&&typeof s=="object"&&typeof s.then=="function"){var h=yy(s,l);Nn(t,e,h,Ft(t))}else Nn(t,e,l,Ft(t))}catch(v){Nn(t,e,{then:function(){},status:"rejected",reason:v},Ft())}finally{X.p=i,u!==null&&c.types!==null&&(u.types=c.types),M.T=u}}function Ey(){}function Oc(t,e,a,l){if(t.tag!==5)throw Error(N(476));var n=Zm(t).queue;Xm(t,n,e,qa,a===null?Ey:function(){return Vm(t),a(l)})}function Zm(t){var e=t.memoizedState;if(e!==null)return e;e={memoizedState:qa,baseState:qa,baseQueue:null,queue:{pending:null,lanes:0,dispatch:null,lastRenderedReducer:ke,lastRenderedState:qa},next:null};var a={};return e.next={memoizedState:a,baseState:a,baseQueue:null,queue:{pending:null,lanes:0,dispatch:null,lastRenderedReducer:ke,lastRenderedState:a},next:null},t.memoizedState=e,t=t.alternate,t!==null&&(t.memoizedState=e),e}function Vm(t){var e=Zm(t);e.next===null&&(e=t.alternate.memoizedState),Nn(t,e.next.queue,{},Ft())}function Ur(){return zt(Gn)}function Km(){return mt().memoizedState}function Jm(){return mt().memoizedState}function Dy(t){for(var e=t.return;e!==null;){switch(e.tag){case 24:case 3:var a=Ft();t=fa(a);var l=ma(e,t,a);l!==null&&(Lt(l,e,a),vn(l,e,a)),e={cache:yr()},t.payload=e;return}e=e.return}}function Ay(t,e,a){var l=Ft();a={lane:l,revertLane:0,gesture:null,action:a,hasEagerState:!1,eagerState:null,next:null},Qu(t)?$m(e,a):(a=mr(t,e,a,l),a!==null&&(Lt(a,t,l),Wm(a,e,l)))}function Pm(t,e,a){var l=Ft();Nn(t,e,a,l)}function Nn(t,e,a,l){var n={lane:l,revertLane:0,gesture:null,action:a,hasEagerState:!1,eagerState:null,next:null};if(Qu(t))$m(e,n);else{var i=t.alternate;if(t.lanes===0&&(i===null||i.lanes===0)&&(i=e.lastRenderedReducer,i!==null))try{var u=e.lastRenderedState,c=i(u,a);if(n.hasEagerState=!0,n.eagerState=c,It(c,u))return Bu(t,e,n,0),I===null&&qu(),!1}catch(s){}if(a=mr(t,e,n,l),a!==null)return Lt(a,t,l),Wm(a,e,l),!0}return!1}function Or(t,e,a,l){if(l={lane:2,revertLane:jr(),gesture:null,action:l,hasEagerState:!1,eagerState:null,next:null},Qu(t)){if(e)throw Error(N(479))}else e=mr(t,a,l,2),e!==null&&Lt(e,t,2)}function Qu(t){var e=t.alternate;return t===O||e!==null&&e===O}function $m(t,e){Al=mu=!0;var a=t.pending;a===null?e.next=e:(e.next=a.next,a.next=e),t.pending=e}function Wm(t,e,a){if((a&4194048)!==0){var l=e.lanes;l&=t.pendingLanes,a|=l,e.lanes=a,wf(t,a)}}var wn={readContext:zt,use:Yu,useCallback:st,useContext:st,useEffect:st,useImperativeHandle:st,useLayoutEffect:st,useInsertionEffect:st,useMemo:st,useReducer:st,useRef:st,useState:st,useDebugValue:st,useDeferredValue:st,useTransition:st,useSyncExternalStore:st,useId:st,useHostTransitionStatus:st,useFormState:st,useActionState:st,useOptimistic:st,useMemoCache:st,useCacheRefresh:st};wn.useEffectEvent=st;var Fm={readContext:zt,use:Yu,useCallback:function(t,e){return Ot().memoizedState=[t,e===void 0?null:e],t},useContext:zt,useEffect:qd,useImperativeHandle:function(t,e,a){a=a!=null?a.concat([t]):null,Ki(4194308,4,Gm.bind(null,e,t),a)},useLayoutEffect:function(t,e){return Ki(4194308,4,t,e)},useInsertionEffect:function(t,e){Ki(4,2,t,e)},useMemo:function(t,e){var a=Ot();e=e===void 0?null:e;var l=t();if(ja){ia(!0);try{t()}finally{ia(!1)}}return a.memoizedState=[l,e],l},useReducer:function(t,e,a){var l=Ot();if(a!==void 0){var n=a(e);if(ja){ia(!0);try{a(e)}finally{ia(!1)}}}else n=e;return l.memoizedState=l.baseState=n,t={pending:null,lanes:0,dispatch:null,lastRenderedReducer:t,lastRenderedState:n},l.queue=t,t=t.dispatch=Ay.bind(null,O,t),[l.memoizedState,t]},useRef:function(t){var e=Ot();return t={current:t},e.memoizedState=t},useState:function(t){t=Cc(t);var e=t.queue,a=Pm.bind(null,O,e);return e.dispatch=a,[t.memoizedState,a]},useDebugValue:Mr,useDeferredValue:function(t,e){var a=Ot();return Cr(a,t,e)},useTransition:function(){var t=Cc(!1);return t=Xm.bind(null,O,t.queue,!0,!1),Ot().memoizedState=t,[!1,t]},useSyncExternalStore:function(t,e,a){var l=O,n=Ot();if(Q){if(a===void 0)throw Error(N(407));a=a()}else{if(a=e(),I===null)throw Error(N(349));(G&127)!==0||Am(l,e,a)}n.memoizedState=a;var i={value:a,getSnapshot:e};return n.queue=i,qd(zm.bind(null,l,i,t),[t]),l.flags|=2048,Ul(9,{destroy:void 0},Tm.bind(null,l,i,a,e),null),a},useId:function(){var t=Ot(),e=I.identifierPrefix;if(Q){var a=Se,l=xe;a=(l&~(1<<32-Wt(l)-1)).toString(32)+a,e="_"+e+"R_"+a,a=gu++,0<a&&(e+="H"+a.toString(32)),e+="_"}else a=hy++,e="_"+e+"r_"+a.toString(32)+"_";return t.memoizedState=e},useHostTransitionStatus:Ur,useFormState:Cd,useActionState:Cd,useOptimistic:function(t){var e=Ot();e.memoizedState=e.baseState=t;var a={pending:null,lanes:0,dispatch:null,lastRenderedReducer:null,lastRenderedState:null};return e.queue=a,e=Or.bind(null,O,!0,a),a.dispatch=e,[t,e]},useMemoCache:zr,useCacheRefresh:function(){return Ot().memoizedState=Dy.bind(null,O)},useEffectEvent:function(t){var e=Ot(),a={impl:t};return e.memoizedState=a,function(){if((k&2)!==0)throw Error(N(440));return a.impl.apply(void 0,arguments)}}},qr={readContext:zt,use:Yu,useCallback:Lm,useContext:zt,useEffect:_r,useImperativeHandle:Qm,useInsertionEffect:Hm,useLayoutEffect:Ym,useMemo:jm,useReducer:Vi,useRef:Bm,useState:function(){return Vi(ke)},useDebugValue:Mr,useDeferredValue:function(t,e){var a=mt();return km(a,$.memoizedState,t,e)},useTransition:function(){var t=Vi(ke)[0],e=mt().memoizedState;return[typeof t=="boolean"?t:Pn(t),e]},useSyncExternalStore:Dm,useId:Km,useHostTransitionStatus:Ur,useFormState:Ud,useActionState:Ud,useOptimistic:function(t,e){var a=mt();return Mm(a,$,t,e)},useMemoCache:zr,useCacheRefresh:Jm};qr.useEffectEvent=wm;var Im={readContext:zt,use:Yu,useCallback:Lm,useContext:zt,useEffect:_r,useImperativeHandle:Qm,useInsertionEffect:Hm,useLayoutEffect:Ym,useMemo:jm,useReducer:Lo,useRef:Bm,useState:function(){return Lo(ke)},useDebugValue:Mr,useDeferredValue:function(t,e){var a=mt();return $===null?Cr(a,t,e):km(a,$.memoizedState,t,e)},useTransition:function(){var t=Lo(ke)[0],e=mt().memoizedState;return[typeof t=="boolean"?t:Pn(t),e]},useSyncExternalStore:Dm,useId:Km,useHostTransitionStatus:Ur,useFormState:Od,useActionState:Od,useOptimistic:function(t,e){var a=mt();return $!==null?Mm(a,$,t,e):(a.baseState=t,[t,a.queue.dispatch])},useMemoCache:zr,useCacheRefresh:Jm};Im.useEffectEvent=wm;function jo(t,e,a,l){e=t.memoizedState,a=a(l,e),a=a==null?e:nt({},e,a),t.memoizedState=a,t.lanes===0&&(t.updateQueue.baseState=a)}var qc={enqueueSetState:function(t,e,a){t=t._reactInternals;var l=Ft(),n=fa(l);n.payload=e,a!=null&&(n.callback=a),e=ma(t,n,l),e!==null&&(Lt(e,t,l),vn(e,t,l))},enqueueReplaceState:function(t,e,a){t=t._reactInternals;var l=Ft(),n=fa(l);n.tag=1,n.payload=e,a!=null&&(n.callback=a),e=ma(t,n,l),e!==null&&(Lt(e,t,l),vn(e,t,l))},enqueueForceUpdate:function(t,e){t=t._reactInternals;var a=Ft(),l=fa(a);l.tag=2,e!=null&&(l.callback=e),e=ma(t,l,a),e!==null&&(Lt(e,t,a),vn(e,t,a))}};function Bd(t,e,a,l,n,i,u){return t=t.stateNode,typeof t.shouldComponentUpdate=="function"?t.shouldComponentUpdate(l,i,u):e.prototype&&e.prototype.isPureReactComponent?!Cn(a,l)||!Cn(n,i):!0}function wd(t,e,a,l){t=e.state,typeof e.componentWillReceiveProps=="function"&&e.componentWillReceiveProps(a,l),typeof e.UNSAFE_componentWillReceiveProps=="function"&&e.UNSAFE_componentWillReceiveProps(a,l),e.state!==t&&qc.enqueueReplaceState(e,e.state,null)}function ka(t,e){var a=e;if("ref"in e){a={};for(var l in e)l!=="ref"&&(a[l]=e[l])}if(t=t.defaultProps){a===e&&(a=nt({},a));for(var n in t)a[n]===void 0&&(a[n]=t[n])}return a}function tg(t){uu(t)}function eg(t){console.error(t)}function ag(t){uu(t)}function pu(t,e){try{var a=t.onUncaughtError;a(e.value,{componentStack:e.stack})}catch(l){setTimeout(function(){throw l})}}function Hd(t,e,a){try{var l=t.onCaughtError;l(a.value,{componentStack:a.stack,errorBoundary:e.tag===1?e.stateNode:null})}catch(n){setTimeout(function(){throw n})}}function Bc(t,e,a){return a=fa(a),a.tag=3,a.payload={element:null},a.callback=function(){pu(t,e)},a}function lg(t){return t=fa(t),t.tag=3,t}function ng(t,e,a,l){var n=a.type.getDerivedStateFromError;if(typeof n=="function"){var i=l.value;t.payload=function(){return n(i)},t.callback=function(){Hd(e,a,l)}}var u=a.stateNode;u!==null&&typeof u.componentDidCatch=="function"&&(t.callback=function(){Hd(e,a,l),typeof n!="function"&&(ga===null?ga=new Set([this]):ga.add(this));var c=l.stack;this.componentDidCatch(l.value,{componentStack:c!==null?c:""})})}function Ty(t,e,a,l,n){if(a.flags|=32768,l!==null&&typeof l=="object"&&typeof l.then=="function"){if(e=a.alternate,e!==null&&Ql(e,a,n,!0),a=te.current,a!==null){switch(a.tag){case 31:case 13:return re===null?xu():a.alternate===null&&dt===0&&(dt=3),a.flags&=-257,a.flags|=65536,a.lanes=n,l===su?a.flags|=16384:(e=a.updateQueue,e===null?a.updateQueue=new Set([l]):e.add(l),Io(t,l,n)),!1;case 22:return a.flags|=65536,l===su?a.flags|=16384:(e=a.updateQueue,e===null?(e={transitions:null,markerInstances:null,retryQueue:new Set([l])},a.updateQueue=e):(a=e.retryQueue,a===null?e.retryQueue=new Set([l]):a.add(l)),Io(t,l,n)),!1}throw Error(N(435,a.tag))}return Io(t,l,n),xu(),!1}if(Q)return e=te.current,e!==null?((e.flags&65536)===0&&(e.flags|=256),e.flags|=65536,e.lanes=n,l!==Nc&&(t=Error(N(422),{cause:l}),On(oe(t,a)))):(l!==Nc&&(e=Error(N(423),{cause:l}),On(oe(e,a))),t=t.current.alternate,t.flags|=65536,n&=-n,t.lanes|=n,l=oe(l,a),n=Bc(t.stateNode,l,n),Qo(t,n),dt!==4&&(dt=2)),!1;var i=Error(N(520),{cause:l});if(i=oe(i,a),An===null?An=[i]:An.push(i),dt!==4&&(dt=2),e===null)return!0;l=oe(l,a),a=e;do{switch(a.tag){case 3:return a.flags|=65536,t=n&-n,a.lanes|=t,t=Bc(a.stateNode,l,t),Qo(a,t),!1;case 1:if(e=a.type,i=a.stateNode,(a.flags&128)===0&&(typeof e.getDerivedStateFromError=="function"||i!==null&&typeof i.componentDidCatch=="function"&&(ga===null||!ga.has(i))))return a.flags|=65536,n&=-n,a.lanes|=n,n=lg(n),ng(n,t,a,l),Qo(a,n),!1}a=a.return}while(a!==null);return!1}var Br=Error(N(461)),ht=!1;function Dt(t,e,a,l){e.child=t===null?hm(e,null,a,l):La(e,t.child,a,l)}function Yd(t,e,a,l,n){a=a.render;var i=e.ref;if("ref"in l){var u={};for(var c in l)c!=="ref"&&(u[c]=l[c])}else u=l;return Qa(e),l=Er(t,e,a,u,i,n),c=Dr(),t!==null&&!ht?(Ar(t,e,n),Xe(t,e,n)):(Q&&c&&pr(e),e.flags|=1,Dt(t,e,l,n),e.child)}function Gd(t,e,a,l,n){if(t===null){var i=a.type;return typeof i=="function"&&!gr(i)&&i.defaultProps===void 0&&a.compare===null?(e.tag=15,e.type=i,ig(t,e,i,l,n)):(t=Xi(a.type,null,l,e,e.mode,n),t.ref=e.ref,t.return=e,e.child=t)}if(i=t.child,!wr(t,n)){var u=i.memoizedProps;if(a=a.compare,a=a!==null?a:Cn,a(u,l)&&t.ref===e.ref)return Xe(t,e,n)}return e.flags|=1,t=Ye(i,l),t.ref=e.ref,t.return=e,e.child=t}function ig(t,e,a,l,n){if(t!==null){var i=t.memoizedProps;if(Cn(i,l)&&t.ref===e.ref)if(ht=!1,e.pendingProps=l=i,wr(t,n))(t.flags&131072)!==0&&(ht=!0);else return e.lanes=t.lanes,Xe(t,e,n)}return wc(t,e,a,l,n)}function ug(t,e,a,l){var n=l.children,i=t!==null?t.memoizedState:null;if(t===null&&e.stateNode===null&&(e.stateNode={_visibility:1,_pendingMarkers:null,_retryCache:null,_transitions:null}),l.mode==="hidden"){if((e.flags&128)!==0){if(i=i!==null?i.baseLanes|a:a,t!==null){for(l=e.child=t.child,n=0;l!==null;)n=n|l.lanes|l.childLanes,l=l.sibling;l=n&~i}else l=0,e.child=null;return Qd(t,e,i,a,l)}if((a&536870912)!==0)e.memoizedState={baseLanes:0,cachePool:null},t!==null&&Zi(e,i!==null?i.cachePool:null),i!==null?Rd(e,i):_c(),Sm(e);else return l=e.lanes=536870912,Qd(t,e,i!==null?i.baseLanes|a:a,a,l)}else i!==null?(Zi(e,i.cachePool),Rd(e,i),la(e),e.memoizedState=null):(t!==null&&Zi(e,null),_c(),la(e));return Dt(t,e,n,a),e.child}function mn(t,e){return t!==null&&t.tag===22||e.stateNode!==null||(e.stateNode={_visibility:1,_pendingMarkers:null,_retryCache:null,_transitions:null}),e.sibling}function Qd(t,e,a,l,n){var i=hr();return i=i===null?null:{parent:yt._currentValue,pool:i},e.memoizedState={baseLanes:a,cachePool:i},t!==null&&Zi(e,null),_c(),Sm(e),t!==null&&Ql(t,e,l,!0),e.childLanes=n,null}function Ji(t,e){return e=bu({mode:e.mode,children:e.children},t.mode),e.ref=t.ref,t.child=e,e.return=t,e}function Ld(t,e,a){return La(e,t.child,null,a),t=Ji(e,e.pendingProps),t.flags|=2,Vt(e),e.memoizedState=null,t}function zy(t,e,a){var l=e.pendingProps,n=(e.flags&128)!==0;if(e.flags&=-129,t===null){if(Q){if(l.mode==="hidden")return t=Ji(e,l),e.lanes=536870912,mn(null,t);if(Mc(e),(t=lt)?(t=Fg(t,ce),t=t!==null&&t.data==="&"?t:null,t!==null&&(e.memoizedState={dehydrated:t,treeContext:va!==null?{id:xe,overflow:Se}:null,retryLane:536870912,hydrationErrors:null},a=dm(t),a.return=e,e.child=a,Tt=e,lt=null)):t=null,t===null)throw xa(e);return e.lanes=536870912,null}return Ji(e,l)}var i=t.memoizedState;if(i!==null){var u=i.dehydrated;if(Mc(e),n)if(e.flags&256)e.flags&=-257,e=Ld(t,e,a);else if(e.memoizedState!==null)e.child=t.child,e.flags|=128,e=null;else throw Error(N(558));else if(ht||Ql(t,e,a,!1),n=(a&t.childLanes)!==0,ht||n){if(l=I,l!==null&&(u=Hf(l,a),u!==0&&u!==i.retryLane))throw i.retryLane=u,Ka(t,u),Lt(l,t,u),Br;xu(),e=Ld(t,e,a)}else t=i.treeContext,lt=se(u.nextSibling),Tt=e,Q=!0,da=null,ce=!1,t!==null&&mm(e,t),e=Ji(e,l),e.flags|=4096;return e}return t=Ye(t.child,{mode:l.mode,children:l.children}),t.ref=e.ref,e.child=t,t.return=e,t}function Pi(t,e){var a=e.ref;if(a===null)t!==null&&t.ref!==null&&(e.flags|=4194816);else{if(typeof a!="function"&&typeof a!="object")throw Error(N(284));(t===null||t.ref!==a)&&(e.flags|=4194816)}}function wc(t,e,a,l,n){return Qa(e),a=Er(t,e,a,l,void 0,n),l=Dr(),t!==null&&!ht?(Ar(t,e,n),Xe(t,e,n)):(Q&&l&&pr(e),e.flags|=1,Dt(t,e,a,n),e.child)}function jd(t,e,a,l,n,i){return Qa(e),e.updateQueue=null,a=Em(e,l,a,n),Nm(t),l=Dr(),t!==null&&!ht?(Ar(t,e,i),Xe(t,e,i)):(Q&&l&&pr(e),e.flags|=1,Dt(t,e,a,i),e.child)}function kd(t,e,a,l,n){if(Qa(e),e.stateNode===null){var i=bl,u=a.contextType;typeof u=="object"&&u!==null&&(i=zt(u)),i=new a(l,i),e.memoizedState=i.state!==null&&i.state!==void 0?i.state:null,i.updater=qc,e.stateNode=i,i._reactInternals=e,i=e.stateNode,i.props=l,i.state=e.memoizedState,i.refs={},xr(e),u=a.contextType,i.context=typeof u=="object"&&u!==null?zt(u):bl,i.state=e.memoizedState,u=a.getDerivedStateFromProps,typeof u=="function"&&(jo(e,a,u,l),i.state=e.memoizedState),typeof a.getDerivedStateFromProps=="function"||typeof i.getSnapshotBeforeUpdate=="function"||typeof i.UNSAFE_componentWillMount!="function"&&typeof i.componentWillMount!="function"||(u=i.state,typeof i.componentWillMount=="function"&&i.componentWillMount(),typeof i.UNSAFE_componentWillMount=="function"&&i.UNSAFE_componentWillMount(),u!==i.state&&qc.enqueueReplaceState(i,i.state,null),Sn(e,l,i,n),xn(),i.state=e.memoizedState),typeof i.componentDidMount=="function"&&(e.flags|=4194308),l=!0}else if(t===null){i=e.stateNode;var c=e.memoizedProps,s=ka(a,c);i.props=s;var m=i.context,h=a.contextType;u=bl,typeof h=="object"&&h!==null&&(u=zt(h));var v=a.getDerivedStateFromProps;h=typeof v=="function"||typeof i.getSnapshotBeforeUpdate=="function",c=e.pendingProps!==c,h||typeof i.UNSAFE_componentWillReceiveProps!="function"&&typeof i.componentWillReceiveProps!="function"||(c||m!==u)&&wd(e,i,l,u),ta=!1;var b=e.memoizedState;i.state=b,Sn(e,l,i,n),xn(),m=e.memoizedState,c||b!==m||ta?(typeof v=="function"&&(jo(e,a,v,l),m=e.memoizedState),(s=ta||Bd(e,a,s,l,b,m,u))?(h||typeof i.UNSAFE_componentWillMount!="function"&&typeof i.componentWillMount!="function"||(typeof i.componentWillMount=="function"&&i.componentWillMount(),typeof i.UNSAFE_componentWillMount=="function"&&i.UNSAFE_componentWillMount()),typeof i.componentDidMount=="function"&&(e.flags|=4194308)):(typeof i.componentDidMount=="function"&&(e.flags|=4194308),e.memoizedProps=l,e.memoizedState=m),i.props=l,i.state=m,i.context=u,l=s):(typeof i.componentDidMount=="function"&&(e.flags|=4194308),l=!1)}else{i=e.stateNode,zc(t,e),u=e.memoizedProps,h=ka(a,u),i.props=h,v=e.pendingProps,b=i.context,m=a.contextType,s=bl,typeof m=="object"&&m!==null&&(s=zt(m)),c=a.getDerivedStateFromProps,(m=typeof c=="function"||typeof i.getSnapshotBeforeUpdate=="function")||typeof i.UNSAFE_componentWillReceiveProps!="function"&&typeof i.componentWillReceiveProps!="function"||(u!==v||b!==s)&&wd(e,i,l,s),ta=!1,b=e.memoizedState,i.state=b,Sn(e,l,i,n),xn();var y=e.memoizedState;u!==v||b!==y||ta||t!==null&&t.dependencies!==null&&ru(t.dependencies)?(typeof c=="function"&&(jo(e,a,c,l),y=e.memoizedState),(h=ta||Bd(e,a,h,l,b,y,s)||t!==null&&t.dependencies!==null&&ru(t.dependencies))?(m||typeof i.UNSAFE_componentWillUpdate!="function"&&typeof i.componentWillUpdate!="function"||(typeof i.componentWillUpdate=="function"&&i.componentWillUpdate(l,y,s),typeof i.UNSAFE_componentWillUpdate=="function"&&i.UNSAFE_componentWillUpdate(l,y,s)),typeof i.componentDidUpdate=="function"&&(e.flags|=4),typeof i.getSnapshotBeforeUpdate=="function"&&(e.flags|=1024)):(typeof i.componentDidUpdate!="function"||u===t.memoizedProps&&b===t.memoizedState||(e.flags|=4),typeof i.getSnapshotBeforeUpdate!="function"||u===t.memoizedProps&&b===t.memoizedState||(e.flags|=1024),e.memoizedProps=l,e.memoizedState=y),i.props=l,i.state=y,i.context=s,l=h):(typeof i.componentDidUpdate!="function"||u===t.memoizedProps&&b===t.memoizedState||(e.flags|=4),typeof i.getSnapshotBeforeUpdate!="function"||u===t.memoizedProps&&b===t.memoizedState||(e.flags|=1024),l=!1)}return i=l,Pi(t,e),l=(e.flags&128)!==0,i||l?(i=e.stateNode,a=l&&typeof a.getDerivedStateFromError!="function"?null:i.render(),e.flags|=1,t!==null&&l?(e.child=La(e,t.child,null,n),e.child=La(e,null,a,n)):Dt(t,e,a,n),e.memoizedState=i.state,t=e.child):t=Xe(t,e,n),t}function Xd(t,e,a,l){return Ga(),e.flags|=256,Dt(t,e,a,l),e.child}var ko={dehydrated:null,treeContext:null,retryLane:0,hydrationErrors:null};function Xo(t){return{baseLanes:t,cachePool:pm()}}function Zo(t,e,a){return t=t!==null?t.childLanes&~a:0,e&&(t|=Jt),t}function og(t,e,a){var l=e.pendingProps,n=!1,i=(e.flags&128)!==0,u;if((u=i)||(u=t!==null&&t.memoizedState===null?!1:(ft.current&2)!==0),u&&(n=!0,e.flags&=-129),u=(e.flags&32)!==0,e.flags&=-33,t===null){if(Q){if(n?aa(e):la(e),(t=lt)?(t=Fg(t,ce),t=t!==null&&t.data!=="&"?t:null,t!==null&&(e.memoizedState={dehydrated:t,treeContext:va!==null?{id:xe,overflow:Se}:null,retryLane:536870912,hydrationErrors:null},a=dm(t),a.return=e,e.child=a,Tt=e,lt=null)):t=null,t===null)throw xa(e);return $c(t)?e.lanes=32:e.lanes=536870912,null}var c=l.children;return l=l.fallback,n?(la(e),n=e.mode,c=bu({mode:"hidden",children:c},n),l=Ba(l,n,a,null),c.return=e,l.return=e,c.sibling=l,e.child=c,l=e.child,l.memoizedState=Xo(a),l.childLanes=Zo(t,u,a),e.memoizedState=ko,mn(null,l)):(aa(e),Hc(e,c))}var s=t.memoizedState;if(s!==null&&(c=s.dehydrated,c!==null)){if(i)e.flags&256?(aa(e),e.flags&=-257,e=Vo(t,e,a)):e.memoizedState!==null?(la(e),e.child=t.child,e.flags|=128,e=null):(la(e),c=l.fallback,n=e.mode,l=bu({mode:"visible",children:l.children},n),c=Ba(c,n,a,null),c.flags|=2,l.return=e,c.return=e,l.sibling=c,e.child=l,La(e,t.child,null,a),l=e.child,l.memoizedState=Xo(a),l.childLanes=Zo(t,u,a),e.memoizedState=ko,e=mn(null,l));else if(aa(e),$c(c)){if(u=c.nextSibling&&c.nextSibling.dataset,u)var m=u.dgst;u=m,l=Error(N(419)),l.stack="",l.digest=u,On({value:l,source:null,stack:null}),e=Vo(t,e,a)}else if(ht||Ql(t,e,a,!1),u=(a&t.childLanes)!==0,ht||u){if(u=I,u!==null&&(l=Hf(u,a),l!==0&&l!==s.retryLane))throw s.retryLane=l,Ka(t,l),Lt(u,t,l),Br;Pc(c)||xu(),e=Vo(t,e,a)}else Pc(c)?(e.flags|=192,e.child=t.child,e=null):(t=s.treeContext,lt=se(c.nextSibling),Tt=e,Q=!0,da=null,ce=!1,t!==null&&mm(e,t),e=Hc(e,l.children),e.flags|=4096);return e}return n?(la(e),c=l.fallback,n=e.mode,s=t.child,m=s.sibling,l=Ye(s,{mode:"hidden",children:l.children}),l.subtreeFlags=s.subtreeFlags&65011712,m!==null?c=Ye(m,c):(c=Ba(c,n,a,null),c.flags|=2),c.return=e,l.return=e,l.sibling=c,e.child=l,mn(null,l),l=e.child,c=t.child.memoizedState,c===null?c=Xo(a):(n=c.cachePool,n!==null?(s=yt._currentValue,n=n.parent!==s?{parent:s,pool:s}:n):n=pm(),c={baseLanes:c.baseLanes|a,cachePool:n}),l.memoizedState=c,l.childLanes=Zo(t,u,a),e.memoizedState=ko,mn(t.child,l)):(aa(e),a=t.child,t=a.sibling,a=Ye(a,{mode:"visible",children:l.children}),a.return=e,a.sibling=null,t!==null&&(u=e.deletions,u===null?(e.deletions=[t],e.flags|=16):u.push(t)),e.child=a,e.memoizedState=null,a)}function Hc(t,e){return e=bu({mode:"visible",children:e},t.mode),e.return=t,t.child=e}function bu(t,e){return t=Kt(22,t,null,e),t.lanes=0,t}function Vo(t,e,a){return La(e,t.child,null,a),t=Hc(e,e.pendingProps.children),t.flags|=2,e.memoizedState=null,t}function Zd(t,e,a){t.lanes|=e;var l=t.alternate;l!==null&&(l.lanes|=e),Dc(t.return,e,a)}function Ko(t,e,a,l,n,i){var u=t.memoizedState;u===null?t.memoizedState={isBackwards:e,rendering:null,renderingStartTime:0,last:l,tail:a,tailMode:n,treeForkCount:i}:(u.isBackwards=e,u.rendering=null,u.renderingStartTime=0,u.last=l,u.tail=a,u.tailMode=n,u.treeForkCount=i)}function cg(t,e,a){var l=e.pendingProps,n=l.revealOrder,i=l.tail;l=l.children;var u=ft.current,c=(u&2)!==0;if(c?(u=u&1|2,e.flags|=128):u&=1,tt(ft,u),Dt(t,e,l,a),l=Q?Un:0,!c&&t!==null&&(t.flags&128)!==0)t:for(t=e.child;t!==null;){if(t.tag===13)t.memoizedState!==null&&Zd(t,a,e);else if(t.tag===19)Zd(t,a,e);else if(t.child!==null){t.child.return=t,t=t.child;continue}if(t===e)break t;for(;t.sibling===null;){if(t.return===null||t.return===e)break t;t=t.return}t.sibling.return=t.return,t=t.sibling}switch(n){case"forwards":for(a=e.child,n=null;a!==null;)t=a.alternate,t!==null&&fu(t)===null&&(n=a),a=a.sibling;a=n,a===null?(n=e.child,e.child=null):(n=a.sibling,a.sibling=null),Ko(e,!1,n,a,i,l);break;case"backwards":case"unstable_legacy-backwards":for(a=null,n=e.child,e.child=null;n!==null;){if(t=n.alternate,t!==null&&fu(t)===null){e.child=n;break}t=n.sibling,n.sibling=a,a=n,n=t}Ko(e,!0,a,null,i,l);break;case"together":Ko(e,!1,null,null,void 0,l);break;default:e.memoizedState=null}return e.child}function Xe(t,e,a){if(t!==null&&(e.dependencies=t.dependencies),Na|=e.lanes,(a&e.childLanes)===0)if(t!==null){if(Ql(t,e,a,!1),(a&e.childLanes)===0)return null}else return null;if(t!==null&&e.child!==t.child)throw Error(N(153));if(e.child!==null){for(t=e.child,a=Ye(t,t.pendingProps),e.child=a,a.return=e;t.sibling!==null;)t=t.sibling,a=a.sibling=Ye(t,t.pendingProps),a.return=e;a.sibling=null}return e.child}function wr(t,e){return(t.lanes&e)!==0?!0:(t=t.dependencies,!!(t!==null&&ru(t)))}function Ry(t,e,a){switch(e.tag){case 3:au(e,e.stateNode.containerInfo),ea(e,yt,t.memoizedState.cache),Ga();break;case 27:case 5:dc(e);break;case 4:au(e,e.stateNode.containerInfo);break;case 10:ea(e,e.type,e.memoizedProps.value);break;case 31:if(e.memoizedState!==null)return e.flags|=128,Mc(e),null;break;case 13:var l=e.memoizedState;if(l!==null)return l.dehydrated!==null?(aa(e),e.flags|=128,null):(a&e.child.childLanes)!==0?og(t,e,a):(aa(e),t=Xe(t,e,a),t!==null?t.sibling:null);aa(e);break;case 19:var n=(t.flags&128)!==0;if(l=(a&e.childLanes)!==0,l||(Ql(t,e,a,!1),l=(a&e.childLanes)!==0),n){if(l)return cg(t,e,a);e.flags|=128}if(n=e.memoizedState,n!==null&&(n.rendering=null,n.tail=null,n.lastEffect=null),tt(ft,ft.current),l)break;return null;case 22:return e.lanes=0,ug(t,e,a,e.pendingProps);case 24:ea(e,yt,t.memoizedState.cache)}return Xe(t,e,a)}function rg(t,e,a){if(t!==null)if(t.memoizedProps!==e.pendingProps)ht=!0;else{if(!wr(t,a)&&(e.flags&128)===0)return ht=!1,Ry(t,e,a);ht=(t.flags&131072)!==0}else ht=!1,Q&&(e.flags&1048576)!==0&&fm(e,Un,e.index);switch(e.lanes=0,e.tag){case 16:t:{var l=e.pendingProps;if(t=Ua(e.elementType),e.type=t,typeof t=="function")gr(t)?(l=ka(t,l),e.tag=1,e=kd(null,e,t,l,a)):(e.tag=0,e=wc(null,e,t,l,a));else{if(t!=null){var n=t.$$typeof;if(n===tr){e.tag=11,e=Yd(null,e,t,l,a);break t}else if(n===er){e.tag=14,e=Gd(null,e,t,l,a);break t}}throw e=rc(t)||t,Error(N(306,e,""))}}return e;case 0:return wc(t,e,e.type,e.pendingProps,a);case 1:return l=e.type,n=ka(l,e.pendingProps),kd(t,e,l,n,a);case 3:t:{if(au(e,e.stateNode.containerInfo),t===null)throw Error(N(387));l=e.pendingProps;var i=e.memoizedState;n=i.element,zc(t,e),Sn(e,l,null,a);var u=e.memoizedState;if(l=u.cache,ea(e,yt,l),l!==i.cache&&Ac(e,[yt],a,!0),xn(),l=u.element,i.isDehydrated)if(i={element:l,isDehydrated:!1,cache:u.cache},e.updateQueue.baseState=i,e.memoizedState=i,e.flags&256){e=Xd(t,e,l,a);break t}else if(l!==n){n=oe(Error(N(424)),e),On(n),e=Xd(t,e,l,a);break t}else for(t=e.stateNode.containerInfo,t.nodeType===9?t=t.body:t=t.nodeName==="HTML"?t.ownerDocument.body:t,lt=se(t.firstChild),Tt=e,Q=!0,da=null,ce=!0,a=hm(e,null,l,a),e.child=a;a;)a.flags=a.flags&-3|4096,a=a.sibling;else{if(Ga(),l===n){e=Xe(t,e,a);break t}Dt(t,e,l,a)}e=e.child}return e;case 26:return Pi(t,e),t===null?(a=gf(e.type,null,e.pendingProps,null))?e.memoizedState=a:Q||(a=e.type,t=e.pendingProps,l=Du(sa.current).createElement(a),l[At]=e,l[jt]=t,Rt(l,a,t),Nt(l),e.stateNode=l):e.memoizedState=gf(e.type,t.memoizedProps,e.pendingProps,t.memoizedState),null;case 27:return dc(e),t===null&&Q&&(l=e.stateNode=Ig(e.type,e.pendingProps,sa.current),Tt=e,ce=!0,n=lt,Da(e.type)?(Wc=n,lt=se(l.firstChild)):lt=n),Dt(t,e,e.pendingProps.children,a),Pi(t,e),t===null&&(e.flags|=4194304),e.child;case 5:return t===null&&Q&&((n=l=lt)&&(l=ah(l,e.type,e.pendingProps,ce),l!==null?(e.stateNode=l,Tt=e,lt=se(l.firstChild),ce=!1,n=!0):n=!1),n||xa(e)),dc(e),n=e.type,i=e.pendingProps,u=t!==null?t.memoizedProps:null,l=i.children,Kc(n,i)?l=null:u!==null&&Kc(n,u)&&(e.flags|=32),e.memoizedState!==null&&(n=Er(t,e,vy,null,null,a),Gn._currentValue=n),Pi(t,e),Dt(t,e,l,a),e.child;case 6:return t===null&&Q&&((t=a=lt)&&(a=lh(a,e.pendingProps,ce),a!==null?(e.stateNode=a,Tt=e,lt=null,t=!0):t=!1),t||xa(e)),null;case 13:return og(t,e,a);case 4:return au(e,e.stateNode.containerInfo),l=e.pendingProps,t===null?e.child=La(e,null,l,a):Dt(t,e,l,a),e.child;case 11:return Yd(t,e,e.type,e.pendingProps,a);case 7:return Dt(t,e,e.pendingProps,a),e.child;case 8:return Dt(t,e,e.pendingProps.children,a),e.child;case 12:return Dt(t,e,e.pendingProps.children,a),e.child;case 10:return l=e.pendingProps,ea(e,e.type,l.value),Dt(t,e,l.children,a),e.child;case 9:return n=e.type._context,l=e.pendingProps.children,Qa(e),n=zt(n),l=l(n),e.flags|=1,Dt(t,e,l,a),e.child;case 14:return Gd(t,e,e.type,e.pendingProps,a);case 15:return ig(t,e,e.type,e.pendingProps,a);case 19:return cg(t,e,a);case 31:return zy(t,e,a);case 22:return ug(t,e,a,e.pendingProps);case 24:return Qa(e),l=zt(yt),t===null?(n=hr(),n===null&&(n=I,i=yr(),n.pooledCache=i,i.refCount++,i!==null&&(n.pooledCacheLanes|=a),n=i),e.memoizedState={parent:l,cache:n},xr(e),ea(e,yt,n)):((t.lanes&a)!==0&&(zc(t,e),Sn(e,null,null,a),xn()),n=t.memoizedState,i=e.memoizedState,n.parent!==l?(n={parent:l,cache:l},e.memoizedState=n,e.lanes===0&&(e.memoizedState=e.updateQueue.baseState=n),ea(e,yt,l)):(l=i.cache,ea(e,yt,l),l!==n.cache&&Ac(e,[yt],a,!0))),Dt(t,e,e.pendingProps.children,a),e.child;case 29:throw e.pendingProps}throw Error(N(156,e.tag))}function _e(t){t.flags|=4}function Jo(t,e,a,l,n){if((e=(t.mode&32)!==0)&&(e=!1),e){if(t.flags|=16777216,(n&335544128)===n)if(t.stateNode.complete)t.flags|=8192;else if(Og())t.flags|=8192;else throw Ha=su,vr}else t.flags&=-16777217}function Vd(t,e){if(e.type!=="stylesheet"||(e.state.loading&4)!==0)t.flags&=-16777217;else if(t.flags|=16777216,!ap(e))if(Og())t.flags|=8192;else throw Ha=su,vr}function Oi(t,e){e!==null&&(t.flags|=4),t.flags&16384&&(e=t.tag!==22?qf():536870912,t.lanes|=e,Ol|=e)}function un(t,e){if(!Q)switch(t.tailMode){case"hidden":e=t.tail;for(var a=null;e!==null;)e.alternate!==null&&(a=e),e=e.sibling;a===null?t.tail=null:a.sibling=null;break;case"collapsed":a=t.tail;for(var l=null;a!==null;)a.alternate!==null&&(l=a),a=a.sibling;l===null?e||t.tail===null?t.tail=null:t.tail.sibling=null:l.sibling=null}}function at(t){var e=t.alternate!==null&&t.alternate.child===t.child,a=0,l=0;if(e)for(var n=t.child;n!==null;)a|=n.lanes|n.childLanes,l|=n.subtreeFlags&65011712,l|=n.flags&65011712,n.return=t,n=n.sibling;else for(n=t.child;n!==null;)a|=n.lanes|n.childLanes,l|=n.subtreeFlags,l|=n.flags,n.return=t,n=n.sibling;return t.subtreeFlags|=l,t.childLanes=a,e}function _y(t,e,a){var l=e.pendingProps;switch(br(e),e.tag){case 16:case 15:case 0:case 11:case 7:case 8:case 12:case 9:case 14:return at(e),null;case 1:return at(e),null;case 3:return a=e.stateNode,l=null,t!==null&&(l=t.memoizedState.cache),e.memoizedState.cache!==l&&(e.flags|=2048),Ge(yt),zl(),a.pendingContext&&(a.context=a.pendingContext,a.pendingContext=null),(t===null||t.child===null)&&(nl(e)?_e(e):t===null||t.memoizedState.isDehydrated&&(e.flags&256)===0||(e.flags|=1024,Go())),at(e),null;case 26:var n=e.type,i=e.memoizedState;return t===null?(_e(e),i!==null?(at(e),Vd(e,i)):(at(e),Jo(e,n,null,l,a))):i?i!==t.memoizedState?(_e(e),at(e),Vd(e,i)):(at(e),e.flags&=-16777217):(t=t.memoizedProps,t!==l&&_e(e),at(e),Jo(e,n,t,l,a)),null;case 27:if(lu(e),a=sa.current,n=e.type,t!==null&&e.stateNode!=null)t.memoizedProps!==l&&_e(e);else{if(!l){if(e.stateNode===null)throw Error(N(166));return at(e),null}t=Ee.current,nl(e)?Sd(e,t):(t=Ig(n,l,a),e.stateNode=t,_e(e))}return at(e),null;case 5:if(lu(e),n=e.type,t!==null&&e.stateNode!=null)t.memoizedProps!==l&&_e(e);else{if(!l){if(e.stateNode===null)throw Error(N(166));return at(e),null}if(i=Ee.current,nl(e))Sd(e,i);else{var u=Du(sa.current);switch(i){case 1:i=u.createElementNS("http://www.w3.org/2000/svg",n);break;case 2:i=u.createElementNS("http://www.w3.org/1998/Math/MathML",n);break;default:switch(n){case"svg":i=u.createElementNS("http://www.w3.org/2000/svg",n);break;case"math":i=u.createElementNS("http://www.w3.org/1998/Math/MathML",n);break;case"script":i=u.createElement("div"),i.innerHTML="<script><\/script>",i=i.removeChild(i.firstChild);break;case"select":i=typeof l.is=="string"?u.createElement("select",{is:l.is}):u.createElement("select"),l.multiple?i.multiple=!0:l.size&&(i.size=l.size);break;default:i=typeof l.is=="string"?u.createElement(n,{is:l.is}):u.createElement(n)}}i[At]=e,i[jt]=l;t:for(u=e.child;u!==null;){if(u.tag===5||u.tag===6)i.appendChild(u.stateNode);else if(u.tag!==4&&u.tag!==27&&u.child!==null){u.child.return=u,u=u.child;continue}if(u===e)break t;for(;u.sibling===null;){if(u.return===null||u.return===e)break t;u=u.return}u.sibling.return=u.return,u=u.sibling}e.stateNode=i;t:switch(Rt(i,n,l),n){case"button":case"input":case"select":case"textarea":l=!!l.autoFocus;break t;case"img":l=!0;break t;default:l=!1}l&&_e(e)}}return at(e),Jo(e,e.type,t===null?null:t.memoizedProps,e.pendingProps,a),null;case 6:if(t&&e.stateNode!=null)t.memoizedProps!==l&&_e(e);else{if(typeof l!="string"&&e.stateNode===null)throw Error(N(166));if(t=sa.current,nl(e)){if(t=e.stateNode,a=e.memoizedProps,l=null,n=Tt,n!==null)switch(n.tag){case 27:case 5:l=n.memoizedProps}t[At]=e,t=!!(t.nodeValue===a||l!==null&&l.suppressHydrationWarning===!0||Pg(t.nodeValue,a)),t||xa(e,!0)}else t=Du(t).createTextNode(l),t[At]=e,e.stateNode=t}return at(e),null;case 31:if(a=e.memoizedState,t===null||t.memoizedState!==null){if(l=nl(e),a!==null){if(t===null){if(!l)throw Error(N(318));if(t=e.memoizedState,t=t!==null?t.dehydrated:null,!t)throw Error(N(557));t[At]=e}else Ga(),(e.flags&128)===0&&(e.memoizedState=null),e.flags|=4;at(e),t=!1}else a=Go(),t!==null&&t.memoizedState!==null&&(t.memoizedState.hydrationErrors=a),t=!0;if(!t)return e.flags&256?(Vt(e),e):(Vt(e),null);if((e.flags&128)!==0)throw Error(N(558))}return at(e),null;case 13:if(l=e.memoizedState,t===null||t.memoizedState!==null&&t.memoizedState.dehydrated!==null){if(n=nl(e),l!==null&&l.dehydrated!==null){if(t===null){if(!n)throw Error(N(318));if(n=e.memoizedState,n=n!==null?n.dehydrated:null,!n)throw Error(N(317));n[At]=e}else Ga(),(e.flags&128)===0&&(e.memoizedState=null),e.flags|=4;at(e),n=!1}else n=Go(),t!==null&&t.memoizedState!==null&&(t.memoizedState.hydrationErrors=n),n=!0;if(!n)return e.flags&256?(Vt(e),e):(Vt(e),null)}return Vt(e),(e.flags&128)!==0?(e.lanes=a,e):(a=l!==null,t=t!==null&&t.memoizedState!==null,a&&(l=e.child,n=null,l.alternate!==null&&l.alternate.memoizedState!==null&&l.alternate.memoizedState.cachePool!==null&&(n=l.alternate.memoizedState.cachePool.pool),i=null,l.memoizedState!==null&&l.memoizedState.cachePool!==null&&(i=l.memoizedState.cachePool.pool),i!==n&&(l.flags|=2048)),a!==t&&a&&(e.child.flags|=8192),Oi(e,e.updateQueue),at(e),null);case 4:return zl(),t===null&&kr(e.stateNode.containerInfo),at(e),null;case 10:return Ge(e.type),at(e),null;case 19:if(Et(ft),l=e.memoizedState,l===null)return at(e),null;if(n=(e.flags&128)!==0,i=l.rendering,i===null)if(n)un(l,!1);else{if(dt!==0||t!==null&&(t.flags&128)!==0)for(t=e.child;t!==null;){if(i=fu(t),i!==null){for(e.flags|=128,un(l,!1),t=i.updateQueue,e.updateQueue=t,Oi(e,t),e.subtreeFlags=0,t=a,a=e.child;a!==null;)sm(a,t),a=a.sibling;return tt(ft,ft.current&1|2),Q&&Oe(e,l.treeForkCount),e.child}t=t.sibling}l.tail!==null&&Pt()>hu&&(e.flags|=128,n=!0,un(l,!1),e.lanes=4194304)}else{if(!n)if(t=fu(i),t!==null){if(e.flags|=128,n=!0,t=t.updateQueue,e.updateQueue=t,Oi(e,t),un(l,!0),l.tail===null&&l.tailMode==="hidden"&&!i.alternate&&!Q)return at(e),null}else 2*Pt()-l.renderingStartTime>hu&&a!==536870912&&(e.flags|=128,n=!0,un(l,!1),e.lanes=4194304);l.isBackwards?(i.sibling=e.child,e.child=i):(t=l.last,t!==null?t.sibling=i:e.child=i,l.last=i)}return l.tail!==null?(t=l.tail,l.rendering=t,l.tail=t.sibling,l.renderingStartTime=Pt(),t.sibling=null,a=ft.current,tt(ft,n?a&1|2:a&1),Q&&Oe(e,l.treeForkCount),t):(at(e),null);case 22:case 23:return Vt(e),Sr(),l=e.memoizedState!==null,t!==null?t.memoizedState!==null!==l&&(e.flags|=8192):l&&(e.flags|=8192),l?(a&536870912)!==0&&(e.flags&128)===0&&(at(e),e.subtreeFlags&6&&(e.flags|=8192)):at(e),a=e.updateQueue,a!==null&&Oi(e,a.retryQueue),a=null,t!==null&&t.memoizedState!==null&&t.memoizedState.cachePool!==null&&(a=t.memoizedState.cachePool.pool),l=null,e.memoizedState!==null&&e.memoizedState.cachePool!==null&&(l=e.memoizedState.cachePool.pool),l!==a&&(e.flags|=2048),t!==null&&Et(wa),null;case 24:return a=null,t!==null&&(a=t.memoizedState.cache),e.memoizedState.cache!==a&&(e.flags|=2048),Ge(yt),at(e),null;case 25:return null;case 30:return null}throw Error(N(156,e.tag))}function My(t,e){switch(br(e),e.tag){case 1:return t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 3:return Ge(yt),zl(),t=e.flags,(t&65536)!==0&&(t&128)===0?(e.flags=t&-65537|128,e):null;case 26:case 27:case 5:return lu(e),null;case 31:if(e.memoizedState!==null){if(Vt(e),e.alternate===null)throw Error(N(340));Ga()}return t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 13:if(Vt(e),t=e.memoizedState,t!==null&&t.dehydrated!==null){if(e.alternate===null)throw Error(N(340));Ga()}return t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 19:return Et(ft),null;case 4:return zl(),null;case 10:return Ge(e.type),null;case 22:case 23:return Vt(e),Sr(),t!==null&&Et(wa),t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 24:return Ge(yt),null;case 25:return null;default:return null}}function sg(t,e){switch(br(e),e.tag){case 3:Ge(yt),zl();break;case 26:case 27:case 5:lu(e);break;case 4:zl();break;case 31:e.memoizedState!==null&&Vt(e);break;case 13:Vt(e);break;case 19:Et(ft);break;case 10:Ge(e.type);break;case 22:case 23:Vt(e),Sr(),t!==null&&Et(wa);break;case 24:Ge(yt)}}function $n(t,e){try{var a=e.updateQueue,l=a!==null?a.lastEffect:null;if(l!==null){var n=l.next;a=n;do{if((a.tag&t)===t){l=void 0;var i=a.create,u=a.inst;l=i(),u.destroy=l}a=a.next}while(a!==n)}}catch(c){J(e,e.return,c)}}function Sa(t,e,a){try{var l=e.updateQueue,n=l!==null?l.lastEffect:null;if(n!==null){var i=n.next;l=i;do{if((l.tag&t)===t){var u=l.inst,c=u.destroy;if(c!==void 0){u.destroy=void 0,n=e;var s=a,m=c;try{m()}catch(h){J(n,s,h)}}}l=l.next}while(l!==i)}}catch(h){J(e,e.return,h)}}function dg(t){var e=t.updateQueue;if(e!==null){var a=t.stateNode;try{xm(e,a)}catch(l){J(t,t.return,l)}}}function fg(t,e,a){a.props=ka(t.type,t.memoizedProps),a.state=t.memoizedState;try{a.componentWillUnmount()}catch(l){J(t,e,l)}}function En(t,e){try{var a=t.ref;if(a!==null){switch(t.tag){case 26:case 27:case 5:var l=t.stateNode;break;case 30:l=t.stateNode;break;default:l=t.stateNode}typeof a=="function"?t.refCleanup=a(l):a.current=l}}catch(n){J(t,e,n)}}function Ne(t,e){var a=t.ref,l=t.refCleanup;if(a!==null)if(typeof l=="function")try{l()}catch(n){J(t,e,n)}finally{t.refCleanup=null,t=t.alternate,t!=null&&(t.refCleanup=null)}else if(typeof a=="function")try{a(null)}catch(n){J(t,e,n)}else a.current=null}function mg(t){var e=t.type,a=t.memoizedProps,l=t.stateNode;try{t:switch(e){case"button":case"input":case"select":case"textarea":a.autoFocus&&l.focus();break t;case"img":a.src?l.src=a.src:a.srcSet&&(l.srcset=a.srcSet)}}catch(n){J(t,t.return,n)}}function Po(t,e,a){try{var l=t.stateNode;$y(l,t.type,a,e),l[jt]=e}catch(n){J(t,t.return,n)}}function gg(t){return t.tag===5||t.tag===3||t.tag===26||t.tag===27&&Da(t.type)||t.tag===4}function $o(t){t:for(;;){for(;t.sibling===null;){if(t.return===null||gg(t.return))return null;t=t.return}for(t.sibling.return=t.return,t=t.sibling;t.tag!==5&&t.tag!==6&&t.tag!==18;){if(t.tag===27&&Da(t.type)||t.flags&2||t.child===null||t.tag===4)continue t;t.child.return=t,t=t.child}if(!(t.flags&2))return t.stateNode}}function Yc(t,e,a){var l=t.tag;if(l===5||l===6)t=t.stateNode,e?(a.nodeType===9?a.body:a.nodeName==="HTML"?a.ownerDocument.body:a).insertBefore(t,e):(e=a.nodeType===9?a.body:a.nodeName==="HTML"?a.ownerDocument.body:a,e.appendChild(t),a=a._reactRootContainer,a!=null||e.onclick!==null||(e.onclick=we));else if(l!==4&&(l===27&&Da(t.type)&&(a=t.stateNode,e=null),t=t.child,t!==null))for(Yc(t,e,a),t=t.sibling;t!==null;)Yc(t,e,a),t=t.sibling}function yu(t,e,a){var l=t.tag;if(l===5||l===6)t=t.stateNode,e?a.insertBefore(t,e):a.appendChild(t);else if(l!==4&&(l===27&&Da(t.type)&&(a=t.stateNode),t=t.child,t!==null))for(yu(t,e,a),t=t.sibling;t!==null;)yu(t,e,a),t=t.sibling}function pg(t){var e=t.stateNode,a=t.memoizedProps;try{for(var l=t.type,n=e.attributes;n.length;)e.removeAttributeNode(n[0]);Rt(e,l,a),e[At]=t,e[jt]=a}catch(i){J(t,t.return,i)}}var qe=!1,bt=!1,Wo=!1,Kd=typeof WeakSet=="function"?WeakSet:Set,St=null;function Cy(t,e){if(t=t.containerInfo,Zc=Ru,t=am(t),dr(t)){if("selectionStart"in t)var a={start:t.selectionStart,end:t.selectionEnd};else t:{a=(a=t.ownerDocument)&&a.defaultView||window;var l=a.getSelection&&a.getSelection();if(l&&l.rangeCount!==0){a=l.anchorNode;var n=l.anchorOffset,i=l.focusNode;l=l.focusOffset;try{a.nodeType,i.nodeType}catch(_){a=null;break t}var u=0,c=-1,s=-1,m=0,h=0,v=t,b=null;e:for(;;){for(var y;v!==a||n!==0&&v.nodeType!==3||(c=u+n),v!==i||l!==0&&v.nodeType!==3||(s=u+l),v.nodeType===3&&(u+=v.nodeValue.length),(y=v.firstChild)!==null;)b=v,v=y;for(;;){if(v===t)break e;if(b===a&&++m===n&&(c=u),b===i&&++h===l&&(s=u),(y=v.nextSibling)!==null)break;v=b,b=v.parentNode}v=y}a=c===-1||s===-1?null:{start:c,end:s}}else a=null}a=a||{start:0,end:0}}else a=null;for(Vc={focusedElem:t,selectionRange:a},Ru=!1,St=e;St!==null;)if(e=St,t=e.child,(e.subtreeFlags&1028)!==0&&t!==null)t.return=e,St=t;else for(;St!==null;){switch(e=St,i=e.alternate,t=e.flags,e.tag){case 0:if((t&4)!==0&&(t=e.updateQueue,t=t!==null?t.events:null,t!==null))for(a=0;a<t.length;a++)n=t[a],n.ref.impl=n.nextImpl;break;case 11:case 15:break;case 1:if((t&1024)!==0&&i!==null){t=void 0,a=e,n=i.memoizedProps,i=i.memoizedState,l=a.stateNode;try{var A=ka(a.type,n);t=l.getSnapshotBeforeUpdate(A,i),l.__reactInternalSnapshotBeforeUpdate=t}catch(_){J(a,a.return,_)}}break;case 3:if((t&1024)!==0){if(t=e.stateNode.containerInfo,a=t.nodeType,a===9)Jc(t);else if(a===1)switch(t.nodeName){case"HEAD":case"HTML":case"BODY":Jc(t);break;default:t.textContent=""}}break;case 5:case 26:case 27:case 6:case 4:case 17:break;default:if((t&1024)!==0)throw Error(N(163))}if(t=e.sibling,t!==null){t.return=e.return,St=t;break}St=e.return}}function bg(t,e,a){var l=a.flags;switch(a.tag){case 0:case 11:case 15:Ce(t,a),l&4&&$n(5,a);break;case 1:if(Ce(t,a),l&4)if(t=a.stateNode,e===null)try{t.componentDidMount()}catch(u){J(a,a.return,u)}else{var n=ka(a.type,e.memoizedProps);e=e.memoizedState;try{t.componentDidUpdate(n,e,t.__reactInternalSnapshotBeforeUpdate)}catch(u){J(a,a.return,u)}}l&64&&dg(a),l&512&&En(a,a.return);break;case 3:if(Ce(t,a),l&64&&(t=a.updateQueue,t!==null)){if(e=null,a.child!==null)switch(a.child.tag){case 27:case 5:e=a.child.stateNode;break;case 1:e=a.child.stateNode}try{xm(t,e)}catch(u){J(a,a.return,u)}}break;case 27:e===null&&l&4&&pg(a);case 26:case 5:Ce(t,a),e===null&&l&4&&mg(a),l&512&&En(a,a.return);break;case 12:Ce(t,a);break;case 31:Ce(t,a),l&4&&vg(t,a);break;case 13:Ce(t,a),l&4&&xg(t,a),l&64&&(t=a.memoizedState,t!==null&&(t=t.dehydrated,t!==null&&(a=Qy.bind(null,a),nh(t,a))));break;case 22:if(l=a.memoizedState!==null||qe,!l){e=e!==null&&e.memoizedState!==null||bt,n=qe;var i=bt;qe=l,(bt=e)&&!i?Ue(t,a,(a.subtreeFlags&8772)!==0):Ce(t,a),qe=n,bt=i}break;case 30:break;default:Ce(t,a)}}function yg(t){var e=t.alternate;e!==null&&(t.alternate=null,yg(e)),t.child=null,t.deletions=null,t.sibling=null,t.tag===5&&(e=t.stateNode,e!==null&&ir(e)),t.stateNode=null,t.return=null,t.dependencies=null,t.memoizedProps=null,t.memoizedState=null,t.pendingProps=null,t.stateNode=null,t.updateQueue=null}var ot=null,Gt=!1;function Me(t,e,a){for(a=a.child;a!==null;)hg(t,e,a),a=a.sibling}function hg(t,e,a){if($t&&typeof $t.onCommitFiberUnmount=="function")try{$t.onCommitFiberUnmount(kn,a)}catch(i){}switch(a.tag){case 26:bt||Ne(a,e),Me(t,e,a),a.memoizedState?a.memoizedState.count--:a.stateNode&&(a=a.stateNode,a.parentNode.removeChild(a));break;case 27:bt||Ne(a,e);var l=ot,n=Gt;Da(a.type)&&(ot=a.stateNode,Gt=!1),Me(t,e,a),zn(a.stateNode),ot=l,Gt=n;break;case 5:bt||Ne(a,e);case 6:if(l=ot,n=Gt,ot=null,Me(t,e,a),ot=l,Gt=n,ot!==null)if(Gt)try{(ot.nodeType===9?ot.body:ot.nodeName==="HTML"?ot.ownerDocument.body:ot).removeChild(a.stateNode)}catch(i){J(a,e,i)}else try{ot.removeChild(a.stateNode)}catch(i){J(a,e,i)}break;case 18:ot!==null&&(Gt?(t=ot,rf(t.nodeType===9?t.body:t.nodeName==="HTML"?t.ownerDocument.body:t,a.stateNode),Hl(t)):rf(ot,a.stateNode));break;case 4:l=ot,n=Gt,ot=a.stateNode.containerInfo,Gt=!0,Me(t,e,a),ot=l,Gt=n;break;case 0:case 11:case 14:case 15:Sa(2,a,e),bt||Sa(4,a,e),Me(t,e,a);break;case 1:bt||(Ne(a,e),l=a.stateNode,typeof l.componentWillUnmount=="function"&&fg(a,e,l)),Me(t,e,a);break;case 21:Me(t,e,a);break;case 22:bt=(l=bt)||a.memoizedState!==null,Me(t,e,a),bt=l;break;default:Me(t,e,a)}}function vg(t,e){if(e.memoizedState===null&&(t=e.alternate,t!==null&&(t=t.memoizedState,t!==null))){t=t.dehydrated;try{Hl(t)}catch(a){J(e,e.return,a)}}}function xg(t,e){if(e.memoizedState===null&&(t=e.alternate,t!==null&&(t=t.memoizedState,t!==null&&(t=t.dehydrated,t!==null))))try{Hl(t)}catch(a){J(e,e.return,a)}}function Uy(t){switch(t.tag){case 31:case 13:case 19:var e=t.stateNode;return e===null&&(e=t.stateNode=new Kd),e;case 22:return t=t.stateNode,e=t._retryCache,e===null&&(e=t._retryCache=new Kd),e;default:throw Error(N(435,t.tag))}}function qi(t,e){var a=Uy(t);e.forEach(function(l){if(!a.has(l)){a.add(l);var n=Ly.bind(null,t,l);l.then(n,n)}})}function Ht(t,e){var a=e.deletions;if(a!==null)for(var l=0;l<a.length;l++){var n=a[l],i=t,u=e,c=u;t:for(;c!==null;){switch(c.tag){case 27:if(Da(c.type)){ot=c.stateNode,Gt=!1;break t}break;case 5:ot=c.stateNode,Gt=!1;break t;case 3:case 4:ot=c.stateNode.containerInfo,Gt=!0;break t}c=c.return}if(ot===null)throw Error(N(160));hg(i,u,n),ot=null,Gt=!1,i=n.alternate,i!==null&&(i.return=null),n.return=null}if(e.subtreeFlags&13886)for(e=e.child;e!==null;)Sg(e,t),e=e.sibling}var pe=null;function Sg(t,e){var a=t.alternate,l=t.flags;switch(t.tag){case 0:case 11:case 14:case 15:Ht(e,t),Yt(t),l&4&&(Sa(3,t,t.return),$n(3,t),Sa(5,t,t.return));break;case 1:Ht(e,t),Yt(t),l&512&&(bt||a===null||Ne(a,a.return)),l&64&&qe&&(t=t.updateQueue,t!==null&&(l=t.callbacks,l!==null&&(a=t.shared.hiddenCallbacks,t.shared.hiddenCallbacks=a===null?l:a.concat(l))));break;case 26:var n=pe;if(Ht(e,t),Yt(t),l&512&&(bt||a===null||Ne(a,a.return)),l&4){var i=a!==null?a.memoizedState:null;if(l=t.memoizedState,a===null)if(l===null)if(t.stateNode===null){t:{l=t.type,a=t.memoizedProps,n=n.ownerDocument||n;e:switch(l){case"title":i=n.getElementsByTagName("title")[0],(!i||i[Vn]||i[At]||i.namespaceURI==="http://www.w3.org/2000/svg"||i.hasAttribute("itemprop"))&&(i=n.createElement(l),n.head.insertBefore(i,n.querySelector("head > title"))),Rt(i,l,a),i[At]=t,Nt(i),l=i;break t;case"link":var u=bf("link","href",n).get(l+(a.href||""));if(u){for(var c=0;c<u.length;c++)if(i=u[c],i.getAttribute("href")===(a.href==null||a.href===""?null:a.href)&&i.getAttribute("rel")===(a.rel==null?null:a.rel)&&i.getAttribute("title")===(a.title==null?null:a.title)&&i.getAttribute("crossorigin")===(a.crossOrigin==null?null:a.crossOrigin)){u.splice(c,1);break e}}i=n.createElement(l),Rt(i,l,a),n.head.appendChild(i);break;case"meta":if(u=bf("meta","content",n).get(l+(a.content||""))){for(c=0;c<u.length;c++)if(i=u[c],i.getAttribute("content")===(a.content==null?null:""+a.content)&&i.getAttribute("name")===(a.name==null?null:a.name)&&i.getAttribute("property")===(a.property==null?null:a.property)&&i.getAttribute("http-equiv")===(a.httpEquiv==null?null:a.httpEquiv)&&i.getAttribute("charset")===(a.charSet==null?null:a.charSet)){u.splice(c,1);break e}}i=n.createElement(l),Rt(i,l,a),n.head.appendChild(i);break;default:throw Error(N(468,l))}i[At]=t,Nt(i),l=i}t.stateNode=l}else yf(n,t.type,t.stateNode);else t.stateNode=pf(n,l,t.memoizedProps);else i!==l?(i===null?a.stateNode!==null&&(a=a.stateNode,a.parentNode.removeChild(a)):i.count--,l===null?yf(n,t.type,t.stateNode):pf(n,l,t.memoizedProps)):l===null&&t.stateNode!==null&&Po(t,t.memoizedProps,a.memoizedProps)}break;case 27:Ht(e,t),Yt(t),l&512&&(bt||a===null||Ne(a,a.return)),a!==null&&l&4&&Po(t,t.memoizedProps,a.memoizedProps);break;case 5:if(Ht(e,t),Yt(t),l&512&&(bt||a===null||Ne(a,a.return)),t.flags&32){n=t.stateNode;try{_l(n,"")}catch(A){J(t,t.return,A)}}l&4&&t.stateNode!=null&&(n=t.memoizedProps,Po(t,n,a!==null?a.memoizedProps:n)),l&1024&&(Wo=!0);break;case 6:if(Ht(e,t),Yt(t),l&4){if(t.stateNode===null)throw Error(N(162));l=t.memoizedProps,a=t.stateNode;try{a.nodeValue=l}catch(A){J(t,t.return,A)}}break;case 3:if(Fi=null,n=pe,pe=Au(e.containerInfo),Ht(e,t),pe=n,Yt(t),l&4&&a!==null&&a.memoizedState.isDehydrated)try{Hl(e.containerInfo)}catch(A){J(t,t.return,A)}Wo&&(Wo=!1,Ng(t));break;case 4:l=pe,pe=Au(t.stateNode.containerInfo),Ht(e,t),Yt(t),pe=l;break;case 12:Ht(e,t),Yt(t);break;case 31:Ht(e,t),Yt(t),l&4&&(l=t.updateQueue,l!==null&&(t.updateQueue=null,qi(t,l)));break;case 13:Ht(e,t),Yt(t),t.child.flags&8192&&t.memoizedState!==null!=(a!==null&&a.memoizedState!==null)&&(Lu=Pt()),l&4&&(l=t.updateQueue,l!==null&&(t.updateQueue=null,qi(t,l)));break;case 22:n=t.memoizedState!==null;var s=a!==null&&a.memoizedState!==null,m=qe,h=bt;if(qe=m||n,bt=h||s,Ht(e,t),bt=h,qe=m,Yt(t),l&8192)t:for(e=t.stateNode,e._visibility=n?e._visibility&-2:e._visibility|1,n&&(a===null||s||qe||bt||Oa(t)),a=null,e=t;;){if(e.tag===5||e.tag===26){if(a===null){s=a=e;try{if(i=s.stateNode,n)u=i.style,typeof u.setProperty=="function"?u.setProperty("display","none","important"):u.display="none";else{c=s.stateNode;var v=s.memoizedProps.style,b=v!=null&&v.hasOwnProperty("display")?v.display:null;c.style.display=b==null||typeof b=="boolean"?"":(""+b).trim()}}catch(A){J(s,s.return,A)}}}else if(e.tag===6){if(a===null){s=e;try{s.stateNode.nodeValue=n?"":s.memoizedProps}catch(A){J(s,s.return,A)}}}else if(e.tag===18){if(a===null){s=e;try{var y=s.stateNode;n?sf(y,!0):sf(s.stateNode,!1)}catch(A){J(s,s.return,A)}}}else if((e.tag!==22&&e.tag!==23||e.memoizedState===null||e===t)&&e.child!==null){e.child.return=e,e=e.child;continue}if(e===t)break t;for(;e.sibling===null;){if(e.return===null||e.return===t)break t;a===e&&(a=null),e=e.return}a===e&&(a=null),e.sibling.return=e.return,e=e.sibling}l&4&&(l=t.updateQueue,l!==null&&(a=l.retryQueue,a!==null&&(l.retryQueue=null,qi(t,a))));break;case 19:Ht(e,t),Yt(t),l&4&&(l=t.updateQueue,l!==null&&(t.updateQueue=null,qi(t,l)));break;case 30:break;case 21:break;default:Ht(e,t),Yt(t)}}function Yt(t){var e=t.flags;if(e&2){try{for(var a,l=t.return;l!==null;){if(gg(l)){a=l;break}l=l.return}if(a==null)throw Error(N(160));switch(a.tag){case 27:var n=a.stateNode,i=$o(t);yu(t,i,n);break;case 5:var u=a.stateNode;a.flags&32&&(_l(u,""),a.flags&=-33);var c=$o(t);yu(t,c,u);break;case 3:case 4:var s=a.stateNode.containerInfo,m=$o(t);Yc(t,m,s);break;default:throw Error(N(161))}}catch(h){J(t,t.return,h)}t.flags&=-3}e&4096&&(t.flags&=-4097)}function Ng(t){if(t.subtreeFlags&1024)for(t=t.child;t!==null;){var e=t;Ng(e),e.tag===5&&e.flags&1024&&e.stateNode.reset(),t=t.sibling}}function Ce(t,e){if(e.subtreeFlags&8772)for(e=e.child;e!==null;)bg(t,e.alternate,e),e=e.sibling}function Oa(t){for(t=t.child;t!==null;){var e=t;switch(e.tag){case 0:case 11:case 14:case 15:Sa(4,e,e.return),Oa(e);break;case 1:Ne(e,e.return);var a=e.stateNode;typeof a.componentWillUnmount=="function"&&fg(e,e.return,a),Oa(e);break;case 27:zn(e.stateNode);case 26:case 5:Ne(e,e.return),Oa(e);break;case 22:e.memoizedState===null&&Oa(e);break;case 30:Oa(e);break;default:Oa(e)}t=t.sibling}}function Ue(t,e,a){for(a=a&&(e.subtreeFlags&8772)!==0,e=e.child;e!==null;){var l=e.alternate,n=t,i=e,u=i.flags;switch(i.tag){case 0:case 11:case 15:Ue(n,i,a),$n(4,i);break;case 1:if(Ue(n,i,a),l=i,n=l.stateNode,typeof n.componentDidMount=="function")try{n.componentDidMount()}catch(m){J(l,l.return,m)}if(l=i,n=l.updateQueue,n!==null){var c=l.stateNode;try{var s=n.shared.hiddenCallbacks;if(s!==null)for(n.shared.hiddenCallbacks=null,n=0;n<s.length;n++)vm(s[n],c)}catch(m){J(l,l.return,m)}}a&&u&64&&dg(i),En(i,i.return);break;case 27:pg(i);case 26:case 5:Ue(n,i,a),a&&l===null&&u&4&&mg(i),En(i,i.return);break;case 12:Ue(n,i,a);break;case 31:Ue(n,i,a),a&&u&4&&vg(n,i);break;case 13:Ue(n,i,a),a&&u&4&&xg(n,i);break;case 22:i.memoizedState===null&&Ue(n,i,a),En(i,i.return);break;case 30:break;default:Ue(n,i,a)}e=e.sibling}}function Hr(t,e){var a=null;t!==null&&t.memoizedState!==null&&t.memoizedState.cachePool!==null&&(a=t.memoizedState.cachePool.pool),t=null,e.memoizedState!==null&&e.memoizedState.cachePool!==null&&(t=e.memoizedState.cachePool.pool),t!==a&&(t!=null&&t.refCount++,a!=null&&Jn(a))}function Yr(t,e){t=null,e.alternate!==null&&(t=e.alternate.memoizedState.cache),e=e.memoizedState.cache,e!==t&&(e.refCount++,t!=null&&Jn(t))}function ge(t,e,a,l){if(e.subtreeFlags&10256)for(e=e.child;e!==null;)Eg(t,e,a,l),e=e.sibling}function Eg(t,e,a,l){var n=e.flags;switch(e.tag){case 0:case 11:case 15:ge(t,e,a,l),n&2048&&$n(9,e);break;case 1:ge(t,e,a,l);break;case 3:ge(t,e,a,l),n&2048&&(t=null,e.alternate!==null&&(t=e.alternate.memoizedState.cache),e=e.memoizedState.cache,e!==t&&(e.refCount++,t!=null&&Jn(t)));break;case 12:if(n&2048){ge(t,e,a,l),t=e.stateNode;try{var i=e.memoizedProps,u=i.id,c=i.onPostCommit;typeof c=="function"&&c(u,e.alternate===null?"mount":"update",t.passiveEffectDuration,-0)}catch(s){J(e,e.return,s)}}else ge(t,e,a,l);break;case 31:ge(t,e,a,l);break;case 13:ge(t,e,a,l);break;case 23:break;case 22:i=e.stateNode,u=e.alternate,e.memoizedState!==null?i._visibility&2?ge(t,e,a,l):Dn(t,e):i._visibility&2?ge(t,e,a,l):(i._visibility|=2,ul(t,e,a,l,(e.subtreeFlags&10256)!==0||!1)),n&2048&&Hr(u,e);break;case 24:ge(t,e,a,l),n&2048&&Yr(e.alternate,e);break;default:ge(t,e,a,l)}}function ul(t,e,a,l,n){for(n=n&&((e.subtreeFlags&10256)!==0||!1),e=e.child;e!==null;){var i=t,u=e,c=a,s=l,m=u.flags;switch(u.tag){case 0:case 11:case 15:ul(i,u,c,s,n),$n(8,u);break;case 23:break;case 22:var h=u.stateNode;u.memoizedState!==null?h._visibility&2?ul(i,u,c,s,n):Dn(i,u):(h._visibility|=2,ul(i,u,c,s,n)),n&&m&2048&&Hr(u.alternate,u);break;case 24:ul(i,u,c,s,n),n&&m&2048&&Yr(u.alternate,u);break;default:ul(i,u,c,s,n)}e=e.sibling}}function Dn(t,e){if(e.subtreeFlags&10256)for(e=e.child;e!==null;){var a=t,l=e,n=l.flags;switch(l.tag){case 22:Dn(a,l),n&2048&&Hr(l.alternate,l);break;case 24:Dn(a,l),n&2048&&Yr(l.alternate,l);break;default:Dn(a,l)}e=e.sibling}}var gn=8192;function il(t,e,a){if(t.subtreeFlags&gn)for(t=t.child;t!==null;)Dg(t,e,a),t=t.sibling}function Dg(t,e,a){switch(t.tag){case 26:il(t,e,a),t.flags&gn&&t.memoizedState!==null&&bh(a,pe,t.memoizedState,t.memoizedProps);break;case 5:il(t,e,a);break;case 3:case 4:var l=pe;pe=Au(t.stateNode.containerInfo),il(t,e,a),pe=l;break;case 22:t.memoizedState===null&&(l=t.alternate,l!==null&&l.memoizedState!==null?(l=gn,gn=16777216,il(t,e,a),gn=l):il(t,e,a));break;default:il(t,e,a)}}function Ag(t){var e=t.alternate;if(e!==null&&(t=e.child,t!==null)){e.child=null;do e=t.sibling,t.sibling=null,t=e;while(t!==null)}}function on(t){var e=t.deletions;if((t.flags&16)!==0){if(e!==null)for(var a=0;a<e.length;a++){var l=e[a];St=l,zg(l,t)}Ag(t)}if(t.subtreeFlags&10256)for(t=t.child;t!==null;)Tg(t),t=t.sibling}function Tg(t){switch(t.tag){case 0:case 11:case 15:on(t),t.flags&2048&&Sa(9,t,t.return);break;case 3:on(t);break;case 12:on(t);break;case 22:var e=t.stateNode;t.memoizedState!==null&&e._visibility&2&&(t.return===null||t.return.tag!==13)?(e._visibility&=-3,$i(t)):on(t);break;default:on(t)}}function $i(t){var e=t.deletions;if((t.flags&16)!==0){if(e!==null)for(var a=0;a<e.length;a++){var l=e[a];St=l,zg(l,t)}Ag(t)}for(t=t.child;t!==null;){switch(e=t,e.tag){case 0:case 11:case 15:Sa(8,e,e.return),$i(e);break;case 22:a=e.stateNode,a._visibility&2&&(a._visibility&=-3,$i(e));break;default:$i(e)}t=t.sibling}}function zg(t,e){for(;St!==null;){var a=St;switch(a.tag){case 0:case 11:case 15:Sa(8,a,e);break;case 23:case 22:if(a.memoizedState!==null&&a.memoizedState.cachePool!==null){var l=a.memoizedState.cachePool.pool;l!=null&&l.refCount++}break;case 24:Jn(a.memoizedState.cache)}if(l=a.child,l!==null)l.return=a,St=l;else t:for(a=t;St!==null;){l=St;var n=l.sibling,i=l.return;if(yg(l),l===a){St=null;break t}if(n!==null){n.return=i,St=n;break t}St=i}}}var Oy={getCacheForType:function(t){var e=zt(yt),a=e.data.get(t);return a===void 0&&(a=t(),e.data.set(t,a)),a},cacheSignal:function(){return zt(yt).controller.signal}},qy=typeof WeakMap=="function"?WeakMap:Map,k=0,I=null,w=null,G=0,K=0,Zt=null,oa=!1,jl=!1,Gr=!1,Ze=0,dt=0,Na=0,Ya=0,Qr=0,Jt=0,Ol=0,An=null,Qt=null,Gc=!1,Lu=0,Rg=0,hu=1/0,vu=null,ga=null,vt=0,pa=null,ql=null,Qe=0,Qc=0,Lc=null,_g=null,Tn=0,jc=null;function Ft(){return(k&2)!==0&&G!==0?G&-G:M.T!==null?jr():Yf()}function Mg(){if(Jt===0)if((G&536870912)===0||Q){var t=Di;Di<<=1,(Di&3932160)===0&&(Di=262144),Jt=t}else Jt=536870912;return t=te.current,t!==null&&(t.flags|=32),Jt}function Lt(t,e,a){(t===I&&(K===2||K===9)||t.cancelPendingCommit!==null)&&(Bl(t,0),ca(t,G,Jt,!1)),Zn(t,a),((k&2)===0||t!==I)&&(t===I&&((k&2)===0&&(Ya|=a),dt===4&&ca(t,G,Jt,!1)),Ae(t))}function Cg(t,e,a){if((k&6)!==0)throw Error(N(327));var l=!a&&(e&127)===0&&(e&t.expiredLanes)===0||Xn(t,e),n=l?Hy(t,e):Fo(t,e,!0),i=l;do{if(n===0){jl&&!l&&ca(t,e,0,!1);break}else{if(a=t.current.alternate,i&&!By(a)){n=Fo(t,e,!1),i=!1;continue}if(n===2){if(i=e,t.errorRecoveryDisabledLanes&i)var u=0;else u=t.pendingLanes&-536870913,u=u!==0?u:u&536870912?536870912:0;if(u!==0){e=u;t:{var c=t;n=An;var s=c.current.memoizedState.isDehydrated;if(s&&(Bl(c,u).flags|=256),u=Fo(c,u,!1),u!==2){if(Gr&&!s){c.errorRecoveryDisabledLanes|=i,Ya|=i,n=4;break t}i=Qt,Qt=n,i!==null&&(Qt===null?Qt=i:Qt.push.apply(Qt,i))}n=u}if(i=!1,n!==2)continue}}if(n===1){Bl(t,0),ca(t,e,0,!0);break}t:{switch(l=t,i=n,i){case 0:case 1:throw Error(N(345));case 4:if((e&4194048)!==e)break;case 6:ca(l,e,Jt,!oa);break t;case 2:Qt=null;break;case 3:case 5:break;default:throw Error(N(329))}if((e&62914560)===e&&(n=Lu+300-Pt(),10<n)){if(ca(l,e,Jt,!oa),Mu(l,0,!0)!==0)break t;Qe=e,l.timeoutHandle=Wg(Jd.bind(null,l,a,Qt,vu,Gc,e,Jt,Ya,Ol,oa,i,"Throttled",-0,0),n);break t}Jd(l,a,Qt,vu,Gc,e,Jt,Ya,Ol,oa,i,null,-0,0)}}break}while(!0);Ae(t)}function Jd(t,e,a,l,n,i,u,c,s,m,h,v,b,y){if(t.timeoutHandle=-1,v=e.subtreeFlags,v&8192||(v&16785408)===16785408){v={stylesheets:null,count:0,imgCount:0,imgBytes:0,suspenseyImages:[],waitingForImages:!0,waitingForViewTransition:!1,unsuspend:we},Dg(e,i,v);var A=(i&62914560)===i?Lu-Pt():(i&4194048)===i?Rg-Pt():0;if(A=yh(v,A),A!==null){Qe=i,t.cancelPendingCommit=A($d.bind(null,t,e,i,a,l,n,u,c,s,h,v,null,b,y)),ca(t,i,u,!m);return}}$d(t,e,i,a,l,n,u,c,s)}function By(t){for(var e=t;;){var a=e.tag;if((a===0||a===11||a===15)&&e.flags&16384&&(a=e.updateQueue,a!==null&&(a=a.stores,a!==null)))for(var l=0;l<a.length;l++){var n=a[l],i=n.getSnapshot;n=n.value;try{if(!It(i(),n))return!1}catch(u){return!1}}if(a=e.child,e.subtreeFlags&16384&&a!==null)a.return=e,e=a;else{if(e===t)break;for(;e.sibling===null;){if(e.return===null||e.return===t)return!0;e=e.return}e.sibling.return=e.return,e=e.sibling}}return!0}function ca(t,e,a,l){e&=~Qr,e&=~Ya,t.suspendedLanes|=e,t.pingedLanes&=~e,l&&(t.warmLanes|=e),l=t.expirationTimes;for(var n=e;0<n;){var i=31-Wt(n),u=1<<i;l[i]=-1,n&=~u}a!==0&&Bf(t,a,e)}function ju(){return(k&6)===0?(Wn(0,!1),!1):!0}function Lr(){if(w!==null){if(K===0)var t=w.return;else t=w,He=Ja=null,Tr(t),Dl=null,qn=0,t=w;for(;t!==null;)sg(t.alternate,t),t=t.return;w=null}}function Bl(t,e){var a=t.timeoutHandle;a!==-1&&(t.timeoutHandle=-1,Iy(a)),a=t.cancelPendingCommit,a!==null&&(t.cancelPendingCommit=null,a()),Qe=0,Lr(),I=t,w=a=Ye(t.current,null),G=e,K=0,Zt=null,oa=!1,jl=Xn(t,e),Gr=!1,Ol=Jt=Qr=Ya=Na=dt=0,Qt=An=null,Gc=!1,(e&8)!==0&&(e|=e&32);var l=t.entangledLanes;if(l!==0)for(t=t.entanglements,l&=e;0<l;){var n=31-Wt(l),i=1<<n;e|=t[n],l&=~i}return Ze=e,qu(),a}function Ug(t,e){O=null,M.H=wn,e===Ll||e===wu?(e=Td(),K=3):e===vr?(e=Td(),K=4):K=e===Br?8:e!==null&&typeof e=="object"&&typeof e.then=="function"?6:1,Zt=e,w===null&&(dt=1,pu(t,oe(e,t.current)))}function Og(){var t=te.current;return t===null?!0:(G&4194048)===G?re===null:(G&62914560)===G||(G&536870912)!==0?t===re:!1}function qg(){var t=M.H;return M.H=wn,t===null?wn:t}function Bg(){var t=M.A;return M.A=Oy,t}function xu(){dt=4,oa||(G&4194048)!==G&&te.current!==null||(jl=!0),(Na&134217727)===0&&(Ya&134217727)===0||I===null||ca(I,G,Jt,!1)}function Fo(t,e,a){var l=k;k|=2;var n=qg(),i=Bg();(I!==t||G!==e)&&(vu=null,Bl(t,e)),e=!1;var u=dt;t:do try{if(K!==0&&w!==null){var c=w,s=Zt;switch(K){case 8:Lr(),u=6;break t;case 3:case 2:case 9:case 6:te.current===null&&(e=!0);var m=K;if(K=0,Zt=null,vl(t,c,s,m),a&&jl){u=0;break t}break;default:m=K,K=0,Zt=null,vl(t,c,s,m)}}wy(),u=dt;break}catch(h){Ug(t,h)}while(!0);return e&&t.shellSuspendCounter++,He=Ja=null,k=l,M.H=n,M.A=i,w===null&&(I=null,G=0,qu()),u}function wy(){for(;w!==null;)wg(w)}function Hy(t,e){var a=k;k|=2;var l=qg(),n=Bg();I!==t||G!==e?(vu=null,hu=Pt()+500,Bl(t,e)):jl=Xn(t,e);t:do try{if(K!==0&&w!==null){e=w;var i=Zt;e:switch(K){case 1:K=0,Zt=null,vl(t,e,i,1);break;case 2:case 9:if(Ad(i)){K=0,Zt=null,Pd(e);break}e=function(){K!==2&&K!==9||I!==t||(K=7),Ae(t)},i.then(e,e);break t;case 3:K=7;break t;case 4:K=5;break t;case 7:Ad(i)?(K=0,Zt=null,Pd(e)):(K=0,Zt=null,vl(t,e,i,7));break;case 5:var u=null;switch(w.tag){case 26:u=w.memoizedState;case 5:case 27:var c=w;if(u?ap(u):c.stateNode.complete){K=0,Zt=null;var s=c.sibling;if(s!==null)w=s;else{var m=c.return;m!==null?(w=m,ku(m)):w=null}break e}}K=0,Zt=null,vl(t,e,i,5);break;case 6:K=0,Zt=null,vl(t,e,i,6);break;case 8:Lr(),dt=6;break t;default:throw Error(N(462))}}Yy();break}catch(h){Ug(t,h)}while(!0);return He=Ja=null,M.H=l,M.A=n,k=a,w!==null?0:(I=null,G=0,qu(),dt)}function Yy(){for(;w!==null&&!o0();)wg(w)}function wg(t){var e=rg(t.alternate,t,Ze);t.memoizedProps=t.pendingProps,e===null?ku(t):w=e}function Pd(t){var e=t,a=e.alternate;switch(e.tag){case 15:case 0:e=jd(a,e,e.pendingProps,e.type,void 0,G);break;case 11:e=jd(a,e,e.pendingProps,e.type.render,e.ref,G);break;case 5:Tr(e);default:sg(a,e),e=w=sm(e,Ze),e=rg(a,e,Ze)}t.memoizedProps=t.pendingProps,e===null?ku(t):w=e}function vl(t,e,a,l){He=Ja=null,Tr(e),Dl=null,qn=0;var n=e.return;try{if(Ty(t,n,e,a,G)){dt=1,pu(t,oe(a,t.current)),w=null;return}}catch(i){if(n!==null)throw w=n,i;dt=1,pu(t,oe(a,t.current)),w=null;return}e.flags&32768?(Q||l===1?t=!0:jl||(G&536870912)!==0?t=!1:(oa=t=!0,(l===2||l===9||l===3||l===6)&&(l=te.current,l!==null&&l.tag===13&&(l.flags|=16384))),Hg(e,t)):ku(e)}function ku(t){var e=t;do{if((e.flags&32768)!==0){Hg(e,oa);return}t=e.return;var a=_y(e.alternate,e,Ze);if(a!==null){w=a;return}if(e=e.sibling,e!==null){w=e;return}w=e=t}while(e!==null);dt===0&&(dt=5)}function Hg(t,e){do{var a=My(t.alternate,t);if(a!==null){a.flags&=32767,w=a;return}if(a=t.return,a!==null&&(a.flags|=32768,a.subtreeFlags=0,a.deletions=null),!e&&(t=t.sibling,t!==null)){w=t;return}w=t=a}while(t!==null);dt=6,w=null}function $d(t,e,a,l,n,i,u,c,s){t.cancelPendingCommit=null;do Xu();while(vt!==0);if((k&6)!==0)throw Error(N(327));if(e!==null){if(e===t.current)throw Error(N(177));if(i=e.lanes|e.childLanes,i|=fr,y0(t,a,i,u,c,s),t===I&&(w=I=null,G=0),ql=e,pa=t,Qe=a,Qc=i,Lc=n,_g=l,(e.subtreeFlags&10256)!==0||(e.flags&10256)!==0?(t.callbackNode=null,t.callbackPriority=0,jy(nu,function(){return jg(),null})):(t.callbackNode=null,t.callbackPriority=0),l=(e.flags&13878)!==0,(e.subtreeFlags&13878)!==0||l){l=M.T,M.T=null,n=X.p,X.p=2,u=k,k|=4;try{Cy(t,e,a)}finally{k=u,X.p=n,M.T=l}}vt=1,Yg(),Gg(),Qg()}}function Yg(){if(vt===1){vt=0;var t=pa,e=ql,a=(e.flags&13878)!==0;if((e.subtreeFlags&13878)!==0||a){a=M.T,M.T=null;var l=X.p;X.p=2;var n=k;k|=4;try{Sg(e,t);var i=Vc,u=am(t.containerInfo),c=i.focusedElem,s=i.selectionRange;if(u!==c&&c&&c.ownerDocument&&em(c.ownerDocument.documentElement,c)){if(s!==null&&dr(c)){var m=s.start,h=s.end;if(h===void 0&&(h=m),"selectionStart"in c)c.selectionStart=m,c.selectionEnd=Math.min(h,c.value.length);else{var v=c.ownerDocument||document,b=v&&v.defaultView||window;if(b.getSelection){var y=b.getSelection(),A=c.textContent.length,_=Math.min(s.start,A),L=s.end===void 0?_:Math.min(s.end,A);!y.extend&&_>L&&(u=L,L=_,_=u);var g=hd(c,_),f=hd(c,L);if(g&&f&&(y.rangeCount!==1||y.anchorNode!==g.node||y.anchorOffset!==g.offset||y.focusNode!==f.node||y.focusOffset!==f.offset)){var p=v.createRange();p.setStart(g.node,g.offset),y.removeAllRanges(),_>L?(y.addRange(p),y.extend(f.node,f.offset)):(p.setEnd(f.node,f.offset),y.addRange(p))}}}}for(v=[],y=c;y=y.parentNode;)y.nodeType===1&&v.push({element:y,left:y.scrollLeft,top:y.scrollTop});for(typeof c.focus=="function"&&c.focus(),c=0;c<v.length;c++){var x=v[c];x.element.scrollLeft=x.left,x.element.scrollTop=x.top}}Ru=!!Zc,Vc=Zc=null}finally{k=n,X.p=l,M.T=a}}t.current=e,vt=2}}function Gg(){if(vt===2){vt=0;var t=pa,e=ql,a=(e.flags&8772)!==0;if((e.subtreeFlags&8772)!==0||a){a=M.T,M.T=null;var l=X.p;X.p=2;var n=k;k|=4;try{bg(t,e.alternate,e)}finally{k=n,X.p=l,M.T=a}}vt=3}}function Qg(){if(vt===4||vt===3){vt=0,c0();var t=pa,e=ql,a=Qe,l=_g;(e.subtreeFlags&10256)!==0||(e.flags&10256)!==0?vt=5:(vt=0,ql=pa=null,Lg(t,t.pendingLanes));var n=t.pendingLanes;if(n===0&&(ga=null),nr(a),e=e.stateNode,$t&&typeof $t.onCommitFiberRoot=="function")try{$t.onCommitFiberRoot(kn,e,void 0,(e.current.flags&128)===128)}catch(s){}if(l!==null){e=M.T,n=X.p,X.p=2,M.T=null;try{for(var i=t.onRecoverableError,u=0;u<l.length;u++){var c=l[u];i(c.value,{componentStack:c.stack})}}finally{M.T=e,X.p=n}}(Qe&3)!==0&&Xu(),Ae(t),n=t.pendingLanes,(a&261930)!==0&&(n&42)!==0?t===jc?Tn++:(Tn=0,jc=t):Tn=0,Wn(0,!1)}}function Lg(t,e){(t.pooledCacheLanes&=e)===0&&(e=t.pooledCache,e!=null&&(t.pooledCache=null,Jn(e)))}function Xu(){return Yg(),Gg(),Qg(),jg()}function jg(){if(vt!==5)return!1;var t=pa,e=Qc;Qc=0;var a=nr(Qe),l=M.T,n=X.p;try{X.p=32>a?32:a,M.T=null,a=Lc,Lc=null;var i=pa,u=Qe;if(vt=0,ql=pa=null,Qe=0,(k&6)!==0)throw Error(N(331));var c=k;if(k|=4,Tg(i.current),Eg(i,i.current,u,a),k=c,Wn(0,!1),$t&&typeof $t.onPostCommitFiberRoot=="function")try{$t.onPostCommitFiberRoot(kn,i)}catch(s){}return!0}finally{X.p=n,M.T=l,Lg(t,e)}}function Wd(t,e,a){e=oe(a,e),e=Bc(t.stateNode,e,2),t=ma(t,e,2),t!==null&&(Zn(t,2),Ae(t))}function J(t,e,a){if(t.tag===3)Wd(t,t,a);else for(;e!==null;){if(e.tag===3){Wd(e,t,a);break}else if(e.tag===1){var l=e.stateNode;if(typeof e.type.getDerivedStateFromError=="function"||typeof l.componentDidCatch=="function"&&(ga===null||!ga.has(l))){t=oe(a,t),a=lg(2),l=ma(e,a,2),l!==null&&(ng(a,l,e,t),Zn(l,2),Ae(l));break}}e=e.return}}function Io(t,e,a){var l=t.pingCache;if(l===null){l=t.pingCache=new qy;var n=new Set;l.set(e,n)}else n=l.get(e),n===void 0&&(n=new Set,l.set(e,n));n.has(a)||(Gr=!0,n.add(a),t=Gy.bind(null,t,e,a),e.then(t,t))}function Gy(t,e,a){var l=t.pingCache;l!==null&&l.delete(e),t.pingedLanes|=t.suspendedLanes&a,t.warmLanes&=~a,I===t&&(G&a)===a&&(dt===4||dt===3&&(G&62914560)===G&&300>Pt()-Lu?(k&2)===0&&Bl(t,0):Qr|=a,Ol===G&&(Ol=0)),Ae(t)}function kg(t,e){e===0&&(e=qf()),t=Ka(t,e),t!==null&&(Zn(t,e),Ae(t))}function Qy(t){var e=t.memoizedState,a=0;e!==null&&(a=e.retryLane),kg(t,a)}function Ly(t,e){var a=0;switch(t.tag){case 31:case 13:var l=t.stateNode,n=t.memoizedState;n!==null&&(a=n.retryLane);break;case 19:l=t.stateNode;break;case 22:l=t.stateNode._retryCache;break;default:throw Error(N(314))}l!==null&&l.delete(e),kg(t,a)}function jy(t,e){return ar(t,e)}var Su=null,ol=null,kc=!1,Nu=!1,tc=!1,ra=0;function Ae(t){t!==ol&&t.next===null&&(ol===null?Su=ol=t:ol=ol.next=t),Nu=!0,kc||(kc=!0,Xy())}function Wn(t,e){if(!tc&&Nu){tc=!0;do for(var a=!1,l=Su;l!==null;){if(!e)if(t!==0){var n=l.pendingLanes;if(n===0)var i=0;else{var u=l.suspendedLanes,c=l.pingedLanes;i=(1<<31-Wt(42|t)+1)-1,i&=n&~(u&~c),i=i&201326741?i&201326741|1:i?i|2:0}i!==0&&(a=!0,Fd(l,i))}else i=G,i=Mu(l,l===I?i:0,l.cancelPendingCommit!==null||l.timeoutHandle!==-1),(i&3)===0||Xn(l,i)||(a=!0,Fd(l,i));l=l.next}while(a);tc=!1}}function ky(){Xg()}function Xg(){Nu=kc=!1;var t=0;ra!==0&&Fy()&&(t=ra);for(var e=Pt(),a=null,l=Su;l!==null;){var n=l.next,i=Zg(l,e);i===0?(l.next=null,a===null?Su=n:a.next=n,n===null&&(ol=a)):(a=l,(t!==0||(i&3)!==0)&&(Nu=!0)),l=n}vt!==0&&vt!==5||Wn(t,!1),ra!==0&&(ra=0)}function Zg(t,e){for(var a=t.suspendedLanes,l=t.pingedLanes,n=t.expirationTimes,i=t.pendingLanes&-62914561;0<i;){var u=31-Wt(i),c=1<<u,s=n[u];s===-1?((c&a)===0||(c&l)!==0)&&(n[u]=b0(c,e)):s<=e&&(t.expiredLanes|=c),i&=~c}if(e=I,a=G,a=Mu(t,t===e?a:0,t.cancelPendingCommit!==null||t.timeoutHandle!==-1),l=t.callbackNode,a===0||t===e&&(K===2||K===9)||t.cancelPendingCommit!==null)return l!==null&&l!==null&&_o(l),t.callbackNode=null,t.callbackPriority=0;if((a&3)===0||Xn(t,a)){if(e=a&-a,e===t.callbackPriority)return e;switch(l!==null&&_o(l),nr(a)){case 2:case 8:a=Uf;break;case 32:a=nu;break;case 268435456:a=Of;break;default:a=nu}return l=Vg.bind(null,t),a=ar(a,l),t.callbackPriority=e,t.callbackNode=a,e}return l!==null&&l!==null&&_o(l),t.callbackPriority=2,t.callbackNode=null,2}function Vg(t,e){if(vt!==0&&vt!==5)return t.callbackNode=null,t.callbackPriority=0,null;var a=t.callbackNode;if(Xu()&&t.callbackNode!==a)return null;var l=G;return l=Mu(t,t===I?l:0,t.cancelPendingCommit!==null||t.timeoutHandle!==-1),l===0?null:(Cg(t,l,e),Zg(t,Pt()),t.callbackNode!=null&&t.callbackNode===a?Vg.bind(null,t):null)}function Fd(t,e){if(Xu())return null;Cg(t,e,!0)}function Xy(){th(function(){(k&6)!==0?ar(Cf,ky):Xg()})}function jr(){if(ra===0){var t=Ml;t===0&&(t=Ei,Ei<<=1,(Ei&261888)===0&&(Ei=256)),ra=t}return ra}function Id(t){return t==null||typeof t=="symbol"||typeof t=="boolean"?null:typeof t=="function"?t:Li(""+t)}function tf(t,e){var a=e.ownerDocument.createElement("input");return a.name=e.name,a.value=e.value,t.id&&a.setAttribute("form",t.id),e.parentNode.insertBefore(a,e),t=new FormData(t),a.parentNode.removeChild(a),t}function Zy(t,e,a,l,n){if(e==="submit"&&a&&a.stateNode===n){var i=Id((n[jt]||null).action),u=l.submitter;u&&(e=(e=u[jt]||null)?Id(e.formAction):u.getAttribute("formAction"),e!==null&&(i=e,u=null));var c=new Cu("action","action",null,l,n);t.push({event:c,listeners:[{instance:null,listener:function(){if(l.defaultPrevented){if(ra!==0){var s=u?tf(n,u):new FormData(n);Oc(a,{pending:!0,data:s,method:n.method,action:i},null,s)}}else typeof i=="function"&&(c.preventDefault(),s=u?tf(n,u):new FormData(n),Oc(a,{pending:!0,data:s,method:n.method,action:i},i,s))},currentTarget:n}]})}}for(Bi=0;Bi<Sc.length;Bi++)wi=Sc[Bi],ef=wi.toLowerCase(),af=wi[0].toUpperCase()+wi.slice(1),be(ef,"on"+af);var wi,ef,af,Bi;be(nm,"onAnimationEnd");be(im,"onAnimationIteration");be(um,"onAnimationStart");be("dblclick","onDoubleClick");be("focusin","onFocus");be("focusout","onBlur");be(ry,"onTransitionRun");be(sy,"onTransitionStart");be(dy,"onTransitionCancel");be(om,"onTransitionEnd");Rl("onMouseEnter",["mouseout","mouseover"]);Rl("onMouseLeave",["mouseout","mouseover"]);Rl("onPointerEnter",["pointerout","pointerover"]);Rl("onPointerLeave",["pointerout","pointerover"]);Xa("onChange","change click focusin focusout input keydown keyup selectionchange".split(" "));Xa("onSelect","focusout contextmenu dragend focusin keydown keyup mousedown mouseup selectionchange".split(" "));Xa("onBeforeInput",["compositionend","keypress","textInput","paste"]);Xa("onCompositionEnd","compositionend focusout keydown keypress keyup mousedown".split(" "));Xa("onCompositionStart","compositionstart focusout keydown keypress keyup mousedown".split(" "));Xa("onCompositionUpdate","compositionupdate focusout keydown keypress keyup mousedown".split(" "));var Hn="abort canplay canplaythrough durationchange emptied encrypted ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange resize seeked seeking stalled suspend timeupdate volumechange waiting".split(" "),Vy=new Set("beforetoggle cancel close invalid load scroll scrollend toggle".split(" ").concat(Hn));function Kg(t,e){e=(e&4)!==0;for(var a=0;a<t.length;a++){var l=t[a],n=l.event;l=l.listeners;t:{var i=void 0;if(e)for(var u=l.length-1;0<=u;u--){var c=l[u],s=c.instance,m=c.currentTarget;if(c=c.listener,s!==i&&n.isPropagationStopped())break t;i=c,n.currentTarget=m;try{i(n)}catch(h){uu(h)}n.currentTarget=null,i=s}else for(u=0;u<l.length;u++){if(c=l[u],s=c.instance,m=c.currentTarget,c=c.listener,s!==i&&n.isPropagationStopped())break t;i=c,n.currentTarget=m;try{i(n)}catch(h){uu(h)}n.currentTarget=null,i=s}}}}function B(t,e){var a=e[mc];a===void 0&&(a=e[mc]=new Set);var l=t+"__bubble";a.has(l)||(Jg(e,t,2,!1),a.add(l))}function ec(t,e,a){var l=0;e&&(l|=4),Jg(a,t,l,e)}var Hi="_reactListening"+Math.random().toString(36).slice(2);function kr(t){if(!t[Hi]){t[Hi]=!0,Gf.forEach(function(a){a!=="selectionchange"&&(Vy.has(a)||ec(a,!1,t),ec(a,!0,t))});var e=t.nodeType===9?t:t.ownerDocument;e===null||e[Hi]||(e[Hi]=!0,ec("selectionchange",!1,e))}}function Jg(t,e,a,l){switch(op(e)){case 2:var n=xh;break;case 8:n=Sh;break;default:n=Kr}a=n.bind(null,e,a,t),n=void 0,!hc||e!=="touchstart"&&e!=="touchmove"&&e!=="wheel"||(n=!0),l?n!==void 0?t.addEventListener(e,a,{capture:!0,passive:n}):t.addEventListener(e,a,!0):n!==void 0?t.addEventListener(e,a,{passive:n}):t.addEventListener(e,a,!1)}function ac(t,e,a,l,n){var i=l;if((e&1)===0&&(e&2)===0&&l!==null)t:for(;;){if(l===null)return;var u=l.tag;if(u===3||u===4){var c=l.stateNode.containerInfo;if(c===n)break;if(u===4)for(u=l.return;u!==null;){var s=u.tag;if((s===3||s===4)&&u.stateNode.containerInfo===n)return;u=u.return}for(;c!==null;){if(u=sl(c),u===null)return;if(s=u.tag,s===5||s===6||s===26||s===27){l=i=u;continue t}c=c.parentNode}}l=l.return}Kf(function(){var m=i,h=or(a),v=[];t:{var b=cm.get(t);if(b!==void 0){var y=Cu,A=t;switch(t){case"keypress":if(ki(a)===0)break t;case"keydown":case"keyup":y=L0;break;case"focusin":A="focus",y=qo;break;case"focusout":A="blur",y=qo;break;case"beforeblur":case"afterblur":y=qo;break;case"click":if(a.button===2)break t;case"auxclick":case"dblclick":case"mousedown":case"mousemove":case"mouseup":case"mouseout":case"mouseover":case"contextmenu":y=rd;break;case"drag":case"dragend":case"dragenter":case"dragexit":case"dragleave":case"dragover":case"dragstart":case"drop":y=_0;break;case"touchcancel":case"touchend":case"touchmove":case"touchstart":y=X0;break;case nm:case im:case um:y=U0;break;case om:y=V0;break;case"scroll":case"scrollend":y=z0;break;case"wheel":y=J0;break;case"copy":case"cut":case"paste":y=q0;break;case"gotpointercapture":case"lostpointercapture":case"pointercancel":case"pointerdown":case"pointermove":case"pointerout":case"pointerover":case"pointerup":y=dd;break;case"toggle":case"beforetoggle":y=$0}var _=(e&4)!==0,L=!_&&(t==="scroll"||t==="scrollend"),g=_?b!==null?b+"Capture":null:b;_=[];for(var f=m,p;f!==null;){var x=f;if(p=x.stateNode,x=x.tag,x!==5&&x!==26&&x!==27||p===null||g===null||(x=_n(f,g),x!=null&&_.push(Yn(f,x,p))),L)break;f=f.return}0<_.length&&(b=new y(b,A,null,a,h),v.push({event:b,listeners:_}))}}if((e&7)===0){t:{if(b=t==="mouseover"||t==="pointerover",y=t==="mouseout"||t==="pointerout",b&&a!==yc&&(A=a.relatedTarget||a.fromElement)&&(sl(A)||A[Yl]))break t;if((y||b)&&(b=h.window===h?h:(b=h.ownerDocument)?b.defaultView||b.parentWindow:window,y?(A=a.relatedTarget||a.toElement,y=m,A=A?sl(A):null,A!==null&&(L=jn(A),_=A.tag,A!==L||_!==5&&_!==27&&_!==6)&&(A=null)):(y=null,A=m),y!==A)){if(_=rd,x="onMouseLeave",g="onMouseEnter",f="mouse",(t==="pointerout"||t==="pointerover")&&(_=dd,x="onPointerLeave",g="onPointerEnter",f="pointer"),L=y==null?b:fn(y),p=A==null?b:fn(A),b=new _(x,f+"leave",y,a,h),b.target=L,b.relatedTarget=p,x=null,sl(h)===m&&(_=new _(g,f+"enter",A,a,h),_.target=p,_.relatedTarget=L,x=_),L=x,y&&A)e:{for(_=Ky,g=y,f=A,p=0,x=g;x;x=_(x))p++;x=0;for(var R=f;R;R=_(R))x++;for(;0<p-x;)g=_(g),p--;for(;0<x-p;)f=_(f),x--;for(;p--;){if(g===f||f!==null&&g===f.alternate){_=g;break e}g=_(g),f=_(f)}_=null}else _=null;y!==null&&lf(v,b,y,_,!1),A!==null&&L!==null&&lf(v,L,A,_,!0)}}t:{if(b=m?fn(m):window,y=b.nodeName&&b.nodeName.toLowerCase(),y==="select"||y==="input"&&b.type==="file")var H=pd;else if(gd(b))if(If)H=uy;else{H=ny;var T=ly}else y=b.nodeName,!y||y.toLowerCase()!=="input"||b.type!=="checkbox"&&b.type!=="radio"?m&&ur(m.elementType)&&(H=pd):H=iy;if(H&&(H=H(t,m))){Ff(v,H,a,h);break t}T&&T(t,b,m),t==="focusout"&&m&&b.type==="number"&&m.memoizedProps.value!=null&&bc(b,"number",b.value)}switch(T=m?fn(m):window,t){case"focusin":(gd(T)||T.contentEditable==="true")&&(ml=T,vc=m,yn=null);break;case"focusout":yn=vc=ml=null;break;case"mousedown":xc=!0;break;case"contextmenu":case"mouseup":case"dragend":xc=!1,vd(v,a,h);break;case"selectionchange":if(cy)break;case"keydown":case"keyup":vd(v,a,h)}var C;if(sr)t:{switch(t){case"compositionstart":var q="onCompositionStart";break t;case"compositionend":q="onCompositionEnd";break t;case"compositionupdate":q="onCompositionUpdate";break t}q=void 0}else fl?$f(t,a)&&(q="onCompositionEnd"):t==="keydown"&&a.keyCode===229&&(q="onCompositionStart");q&&(Pf&&a.locale!=="ko"&&(fl||q!=="onCompositionStart"?q==="onCompositionEnd"&&fl&&(C=Jf()):(ua=h,cr="value"in ua?ua.value:ua.textContent,fl=!0)),T=Eu(m,q),0<T.length&&(q=new sd(q,t,null,a,h),v.push({event:q,listeners:T}),C?q.data=C:(C=Wf(a),C!==null&&(q.data=C)))),(C=F0?I0(t,a):ty(t,a))&&(q=Eu(m,"onBeforeInput"),0<q.length&&(T=new sd("onBeforeInput","beforeinput",null,a,h),v.push({event:T,listeners:q}),T.data=C)),Zy(v,t,m,a,h)}Kg(v,e)})}function Yn(t,e,a){return{instance:t,listener:e,currentTarget:a}}function Eu(t,e){for(var a=e+"Capture",l=[];t!==null;){var n=t,i=n.stateNode;if(n=n.tag,n!==5&&n!==26&&n!==27||i===null||(n=_n(t,a),n!=null&&l.unshift(Yn(t,n,i)),n=_n(t,e),n!=null&&l.push(Yn(t,n,i))),t.tag===3)return l;t=t.return}return[]}function Ky(t){if(t===null)return null;do t=t.return;while(t&&t.tag!==5&&t.tag!==27);return t||null}function lf(t,e,a,l,n){for(var i=e._reactName,u=[];a!==null&&a!==l;){var c=a,s=c.alternate,m=c.stateNode;if(c=c.tag,s!==null&&s===l)break;c!==5&&c!==26&&c!==27||m===null||(s=m,n?(m=_n(a,i),m!=null&&u.unshift(Yn(a,m,s))):n||(m=_n(a,i),m!=null&&u.push(Yn(a,m,s)))),a=a.return}u.length!==0&&t.push({event:e,listeners:u})}var Jy=/\r\n?/g,Py=/\u0000|\uFFFD/g;function nf(t){return(typeof t=="string"?t:""+t).replace(Jy,`
`).replace(Py,"")}function Pg(t,e){return e=nf(e),nf(t)===e}function P(t,e,a,l,n,i){switch(a){case"children":typeof l=="string"?e==="body"||e==="textarea"&&l===""||_l(t,l):(typeof l=="number"||typeof l=="bigint")&&e!=="body"&&_l(t,""+l);break;case"className":Ti(t,"class",l);break;case"tabIndex":Ti(t,"tabindex",l);break;case"dir":case"role":case"viewBox":case"width":case"height":Ti(t,a,l);break;case"style":Vf(t,l,i);break;case"data":if(e!=="object"){Ti(t,"data",l);break}case"src":case"href":if(l===""&&(e!=="a"||a!=="href")){t.removeAttribute(a);break}if(l==null||typeof l=="function"||typeof l=="symbol"||typeof l=="boolean"){t.removeAttribute(a);break}l=Li(""+l),t.setAttribute(a,l);break;case"action":case"formAction":if(typeof l=="function"){t.setAttribute(a,"javascript:throw new Error('A React form was unexpectedly submitted. If you called form.submit() manually, consider using form.requestSubmit() instead. If you\\'re trying to use event.stopPropagation() in a submit event handler, consider also calling event.preventDefault().')");break}else typeof i=="function"&&(a==="formAction"?(e!=="input"&&P(t,e,"name",n.name,n,null),P(t,e,"formEncType",n.formEncType,n,null),P(t,e,"formMethod",n.formMethod,n,null),P(t,e,"formTarget",n.formTarget,n,null)):(P(t,e,"encType",n.encType,n,null),P(t,e,"method",n.method,n,null),P(t,e,"target",n.target,n,null)));if(l==null||typeof l=="symbol"||typeof l=="boolean"){t.removeAttribute(a);break}l=Li(""+l),t.setAttribute(a,l);break;case"onClick":l!=null&&(t.onclick=we);break;case"onScroll":l!=null&&B("scroll",t);break;case"onScrollEnd":l!=null&&B("scrollend",t);break;case"dangerouslySetInnerHTML":if(l!=null){if(typeof l!="object"||!("__html"in l))throw Error(N(61));if(a=l.__html,a!=null){if(n.children!=null)throw Error(N(60));t.innerHTML=a}}break;case"multiple":t.multiple=l&&typeof l!="function"&&typeof l!="symbol";break;case"muted":t.muted=l&&typeof l!="function"&&typeof l!="symbol";break;case"suppressContentEditableWarning":case"suppressHydrationWarning":case"defaultValue":case"defaultChecked":case"innerHTML":case"ref":break;case"autoFocus":break;case"xlinkHref":if(l==null||typeof l=="function"||typeof l=="boolean"||typeof l=="symbol"){t.removeAttribute("xlink:href");break}a=Li(""+l),t.setAttributeNS("http://www.w3.org/1999/xlink","xlink:href",a);break;case"contentEditable":case"spellCheck":case"draggable":case"value":case"autoReverse":case"externalResourcesRequired":case"focusable":case"preserveAlpha":l!=null&&typeof l!="function"&&typeof l!="symbol"?t.setAttribute(a,""+l):t.removeAttribute(a);break;case"inert":case"allowFullScreen":case"async":case"autoPlay":case"controls":case"default":case"defer":case"disabled":case"disablePictureInPicture":case"disableRemotePlayback":case"formNoValidate":case"hidden":case"loop":case"noModule":case"noValidate":case"open":case"playsInline":case"readOnly":case"required":case"reversed":case"scoped":case"seamless":case"itemScope":l&&typeof l!="function"&&typeof l!="symbol"?t.setAttribute(a,""):t.removeAttribute(a);break;case"capture":case"download":l===!0?t.setAttribute(a,""):l!==!1&&l!=null&&typeof l!="function"&&typeof l!="symbol"?t.setAttribute(a,l):t.removeAttribute(a);break;case"cols":case"rows":case"size":case"span":l!=null&&typeof l!="function"&&typeof l!="symbol"&&!isNaN(l)&&1<=l?t.setAttribute(a,l):t.removeAttribute(a);break;case"rowSpan":case"start":l==null||typeof l=="function"||typeof l=="symbol"||isNaN(l)?t.removeAttribute(a):t.setAttribute(a,l);break;case"popover":B("beforetoggle",t),B("toggle",t),Qi(t,"popover",l);break;case"xlinkActuate":Re(t,"http://www.w3.org/1999/xlink","xlink:actuate",l);break;case"xlinkArcrole":Re(t,"http://www.w3.org/1999/xlink","xlink:arcrole",l);break;case"xlinkRole":Re(t,"http://www.w3.org/1999/xlink","xlink:role",l);break;case"xlinkShow":Re(t,"http://www.w3.org/1999/xlink","xlink:show",l);break;case"xlinkTitle":Re(t,"http://www.w3.org/1999/xlink","xlink:title",l);break;case"xlinkType":Re(t,"http://www.w3.org/1999/xlink","xlink:type",l);break;case"xmlBase":Re(t,"http://www.w3.org/XML/1998/namespace","xml:base",l);break;case"xmlLang":Re(t,"http://www.w3.org/XML/1998/namespace","xml:lang",l);break;case"xmlSpace":Re(t,"http://www.w3.org/XML/1998/namespace","xml:space",l);break;case"is":Qi(t,"is",l);break;case"innerText":case"textContent":break;default:(!(2<a.length)||a[0]!=="o"&&a[0]!=="O"||a[1]!=="n"&&a[1]!=="N")&&(a=A0.get(a)||a,Qi(t,a,l))}}function Xc(t,e,a,l,n,i){switch(a){case"style":Vf(t,l,i);break;case"dangerouslySetInnerHTML":if(l!=null){if(typeof l!="object"||!("__html"in l))throw Error(N(61));if(a=l.__html,a!=null){if(n.children!=null)throw Error(N(60));t.innerHTML=a}}break;case"children":typeof l=="string"?_l(t,l):(typeof l=="number"||typeof l=="bigint")&&_l(t,""+l);break;case"onScroll":l!=null&&B("scroll",t);break;case"onScrollEnd":l!=null&&B("scrollend",t);break;case"onClick":l!=null&&(t.onclick=we);break;case"suppressContentEditableWarning":case"suppressHydrationWarning":case"innerHTML":case"ref":break;case"innerText":case"textContent":break;default:if(!Qf.hasOwnProperty(a))t:{if(a[0]==="o"&&a[1]==="n"&&(n=a.endsWith("Capture"),e=a.slice(2,n?a.length-7:void 0),i=t[jt]||null,i=i!=null?i[a]:null,typeof i=="function"&&t.removeEventListener(e,i,n),typeof l=="function")){typeof i!="function"&&i!==null&&(a in t?t[a]=null:t.hasAttribute(a)&&t.removeAttribute(a)),t.addEventListener(e,l,n);break t}a in t?t[a]=l:l===!0?t.setAttribute(a,""):Qi(t,a,l)}}}function Rt(t,e,a){switch(e){case"div":case"span":case"svg":case"path":case"a":case"g":case"p":case"li":break;case"img":B("error",t),B("load",t);var l=!1,n=!1,i;for(i in a)if(a.hasOwnProperty(i)){var u=a[i];if(u!=null)switch(i){case"src":l=!0;break;case"srcSet":n=!0;break;case"children":case"dangerouslySetInnerHTML":throw Error(N(137,e));default:P(t,e,i,u,a,null)}}n&&P(t,e,"srcSet",a.srcSet,a,null),l&&P(t,e,"src",a.src,a,null);return;case"input":B("invalid",t);var c=i=u=n=null,s=null,m=null;for(l in a)if(a.hasOwnProperty(l)){var h=a[l];if(h!=null)switch(l){case"name":n=h;break;case"type":u=h;break;case"checked":s=h;break;case"defaultChecked":m=h;break;case"value":i=h;break;case"defaultValue":c=h;break;case"children":case"dangerouslySetInnerHTML":if(h!=null)throw Error(N(137,e));break;default:P(t,e,l,h,a,null)}}kf(t,i,c,s,m,u,n,!1);return;case"select":B("invalid",t),l=u=i=null;for(n in a)if(a.hasOwnProperty(n)&&(c=a[n],c!=null))switch(n){case"value":i=c;break;case"defaultValue":u=c;break;case"multiple":l=c;default:P(t,e,n,c,a,null)}e=i,a=u,t.multiple=!!l,e!=null?Sl(t,!!l,e,!1):a!=null&&Sl(t,!!l,a,!0);return;case"textarea":B("invalid",t),i=n=l=null;for(u in a)if(a.hasOwnProperty(u)&&(c=a[u],c!=null))switch(u){case"value":l=c;break;case"defaultValue":n=c;break;case"children":i=c;break;case"dangerouslySetInnerHTML":if(c!=null)throw Error(N(91));break;default:P(t,e,u,c,a,null)}Zf(t,l,n,i);return;case"option":for(s in a)a.hasOwnProperty(s)&&(l=a[s],l!=null)&&(s==="selected"?t.selected=l&&typeof l!="function"&&typeof l!="symbol":P(t,e,s,l,a,null));return;case"dialog":B("beforetoggle",t),B("toggle",t),B("cancel",t),B("close",t);break;case"iframe":case"object":B("load",t);break;case"video":case"audio":for(l=0;l<Hn.length;l++)B(Hn[l],t);break;case"image":B("error",t),B("load",t);break;case"details":B("toggle",t);break;case"embed":case"source":case"link":B("error",t),B("load",t);case"area":case"base":case"br":case"col":case"hr":case"keygen":case"meta":case"param":case"track":case"wbr":case"menuitem":for(m in a)if(a.hasOwnProperty(m)&&(l=a[m],l!=null))switch(m){case"children":case"dangerouslySetInnerHTML":throw Error(N(137,e));default:P(t,e,m,l,a,null)}return;default:if(ur(e)){for(h in a)a.hasOwnProperty(h)&&(l=a[h],l!==void 0&&Xc(t,e,h,l,a,void 0));return}}for(c in a)a.hasOwnProperty(c)&&(l=a[c],l!=null&&P(t,e,c,l,a,null))}function $y(t,e,a,l){switch(e){case"div":case"span":case"svg":case"path":case"a":case"g":case"p":case"li":break;case"input":var n=null,i=null,u=null,c=null,s=null,m=null,h=null;for(y in a){var v=a[y];if(a.hasOwnProperty(y)&&v!=null)switch(y){case"checked":break;case"value":break;case"defaultValue":s=v;default:l.hasOwnProperty(y)||P(t,e,y,null,l,v)}}for(var b in l){var y=l[b];if(v=a[b],l.hasOwnProperty(b)&&(y!=null||v!=null))switch(b){case"type":i=y;break;case"name":n=y;break;case"checked":m=y;break;case"defaultChecked":h=y;break;case"value":u=y;break;case"defaultValue":c=y;break;case"children":case"dangerouslySetInnerHTML":if(y!=null)throw Error(N(137,e));break;default:y!==v&&P(t,e,b,y,l,v)}}pc(t,u,c,s,m,h,i,n);return;case"select":y=u=c=b=null;for(i in a)if(s=a[i],a.hasOwnProperty(i)&&s!=null)switch(i){case"value":break;case"multiple":y=s;default:l.hasOwnProperty(i)||P(t,e,i,null,l,s)}for(n in l)if(i=l[n],s=a[n],l.hasOwnProperty(n)&&(i!=null||s!=null))switch(n){case"value":b=i;break;case"defaultValue":c=i;break;case"multiple":u=i;default:i!==s&&P(t,e,n,i,l,s)}e=c,a=u,l=y,b!=null?Sl(t,!!a,b,!1):!!l!=!!a&&(e!=null?Sl(t,!!a,e,!0):Sl(t,!!a,a?[]:"",!1));return;case"textarea":y=b=null;for(c in a)if(n=a[c],a.hasOwnProperty(c)&&n!=null&&!l.hasOwnProperty(c))switch(c){case"value":break;case"children":break;default:P(t,e,c,null,l,n)}for(u in l)if(n=l[u],i=a[u],l.hasOwnProperty(u)&&(n!=null||i!=null))switch(u){case"value":b=n;break;case"defaultValue":y=n;break;case"children":break;case"dangerouslySetInnerHTML":if(n!=null)throw Error(N(91));break;default:n!==i&&P(t,e,u,n,l,i)}Xf(t,b,y);return;case"option":for(var A in a)b=a[A],a.hasOwnProperty(A)&&b!=null&&!l.hasOwnProperty(A)&&(A==="selected"?t.selected=!1:P(t,e,A,null,l,b));for(s in l)b=l[s],y=a[s],l.hasOwnProperty(s)&&b!==y&&(b!=null||y!=null)&&(s==="selected"?t.selected=b&&typeof b!="function"&&typeof b!="symbol":P(t,e,s,b,l,y));return;case"img":case"link":case"area":case"base":case"br":case"col":case"embed":case"hr":case"keygen":case"meta":case"param":case"source":case"track":case"wbr":case"menuitem":for(var _ in a)b=a[_],a.hasOwnProperty(_)&&b!=null&&!l.hasOwnProperty(_)&&P(t,e,_,null,l,b);for(m in l)if(b=l[m],y=a[m],l.hasOwnProperty(m)&&b!==y&&(b!=null||y!=null))switch(m){case"children":case"dangerouslySetInnerHTML":if(b!=null)throw Error(N(137,e));break;default:P(t,e,m,b,l,y)}return;default:if(ur(e)){for(var L in a)b=a[L],a.hasOwnProperty(L)&&b!==void 0&&!l.hasOwnProperty(L)&&Xc(t,e,L,void 0,l,b);for(h in l)b=l[h],y=a[h],!l.hasOwnProperty(h)||b===y||b===void 0&&y===void 0||Xc(t,e,h,b,l,y);return}}for(var g in a)b=a[g],a.hasOwnProperty(g)&&b!=null&&!l.hasOwnProperty(g)&&P(t,e,g,null,l,b);for(v in l)b=l[v],y=a[v],!l.hasOwnProperty(v)||b===y||b==null&&y==null||P(t,e,v,b,l,y)}function uf(t){switch(t){case"css":case"script":case"font":case"img":case"image":case"input":case"link":return!0;default:return!1}}function Wy(){if(typeof performance.getEntriesByType=="function"){for(var t=0,e=0,a=performance.getEntriesByType("resource"),l=0;l<a.length;l++){var n=a[l],i=n.transferSize,u=n.initiatorType,c=n.duration;if(i&&c&&uf(u)){for(u=0,c=n.responseEnd,l+=1;l<a.length;l++){var s=a[l],m=s.startTime;if(m>c)break;var h=s.transferSize,v=s.initiatorType;h&&uf(v)&&(s=s.responseEnd,u+=h*(s<c?1:(c-m)/(s-m)))}if(--l,e+=8*(i+u)/(n.duration/1e3),t++,10<t)break}}if(0<t)return e/t/1e6}return navigator.connection&&(t=navigator.connection.downlink,typeof t=="number")?t:5}var Zc=null,Vc=null;function Du(t){return t.nodeType===9?t:t.ownerDocument}function of(t){switch(t){case"http://www.w3.org/2000/svg":return 1;case"http://www.w3.org/1998/Math/MathML":return 2;default:return 0}}function $g(t,e){if(t===0)switch(e){case"svg":return 1;case"math":return 2;default:return 0}return t===1&&e==="foreignObject"?0:t}function Kc(t,e){return t==="textarea"||t==="noscript"||typeof e.children=="string"||typeof e.children=="number"||typeof e.children=="bigint"||typeof e.dangerouslySetInnerHTML=="object"&&e.dangerouslySetInnerHTML!==null&&e.dangerouslySetInnerHTML.__html!=null}var lc=null;function Fy(){var t=window.event;return t&&t.type==="popstate"?t===lc?!1:(lc=t,!0):(lc=null,!1)}var Wg=typeof setTimeout=="function"?setTimeout:void 0,Iy=typeof clearTimeout=="function"?clearTimeout:void 0,cf=typeof Promise=="function"?Promise:void 0,th=typeof queueMicrotask=="function"?queueMicrotask:typeof cf!="undefined"?function(t){return cf.resolve(null).then(t).catch(eh)}:Wg;function eh(t){setTimeout(function(){throw t})}function Da(t){return t==="head"}function rf(t,e){var a=e,l=0;do{var n=a.nextSibling;if(t.removeChild(a),n&&n.nodeType===8)if(a=n.data,a==="/$"||a==="/&"){if(l===0){t.removeChild(n),Hl(e);return}l--}else if(a==="$"||a==="$?"||a==="$~"||a==="$!"||a==="&")l++;else if(a==="html")zn(t.ownerDocument.documentElement);else if(a==="head"){a=t.ownerDocument.head,zn(a);for(var i=a.firstChild;i;){var u=i.nextSibling,c=i.nodeName;i[Vn]||c==="SCRIPT"||c==="STYLE"||c==="LINK"&&i.rel.toLowerCase()==="stylesheet"||a.removeChild(i),i=u}}else a==="body"&&zn(t.ownerDocument.body);a=n}while(a);Hl(e)}function sf(t,e){var a=t;t=0;do{var l=a.nextSibling;if(a.nodeType===1?e?(a._stashedDisplay=a.style.display,a.style.display="none"):(a.style.display=a._stashedDisplay||"",a.getAttribute("style")===""&&a.removeAttribute("style")):a.nodeType===3&&(e?(a._stashedText=a.nodeValue,a.nodeValue=""):a.nodeValue=a._stashedText||""),l&&l.nodeType===8)if(a=l.data,a==="/$"){if(t===0)break;t--}else a!=="$"&&a!=="$?"&&a!=="$~"&&a!=="$!"||t++;a=l}while(a)}function Jc(t){var e=t.firstChild;for(e&&e.nodeType===10&&(e=e.nextSibling);e;){var a=e;switch(e=e.nextSibling,a.nodeName){case"HTML":case"HEAD":case"BODY":Jc(a),ir(a);continue;case"SCRIPT":case"STYLE":continue;case"LINK":if(a.rel.toLowerCase()==="stylesheet")continue}t.removeChild(a)}}function ah(t,e,a,l){for(;t.nodeType===1;){var n=a;if(t.nodeName.toLowerCase()!==e.toLowerCase()){if(!l&&(t.nodeName!=="INPUT"||t.type!=="hidden"))break}else if(l){if(!t[Vn])switch(e){case"meta":if(!t.hasAttribute("itemprop"))break;return t;case"link":if(i=t.getAttribute("rel"),i==="stylesheet"&&t.hasAttribute("data-precedence"))break;if(i!==n.rel||t.getAttribute("href")!==(n.href==null||n.href===""?null:n.href)||t.getAttribute("crossorigin")!==(n.crossOrigin==null?null:n.crossOrigin)||t.getAttribute("title")!==(n.title==null?null:n.title))break;return t;case"style":if(t.hasAttribute("data-precedence"))break;return t;case"script":if(i=t.getAttribute("src"),(i!==(n.src==null?null:n.src)||t.getAttribute("type")!==(n.type==null?null:n.type)||t.getAttribute("crossorigin")!==(n.crossOrigin==null?null:n.crossOrigin))&&i&&t.hasAttribute("async")&&!t.hasAttribute("itemprop"))break;return t;default:return t}}else if(e==="input"&&t.type==="hidden"){var i=n.name==null?null:""+n.name;if(n.type==="hidden"&&t.getAttribute("name")===i)return t}else return t;if(t=se(t.nextSibling),t===null)break}return null}function lh(t,e,a){if(e==="")return null;for(;t.nodeType!==3;)if((t.nodeType!==1||t.nodeName!=="INPUT"||t.type!=="hidden")&&!a||(t=se(t.nextSibling),t===null))return null;return t}function Fg(t,e){for(;t.nodeType!==8;)if((t.nodeType!==1||t.nodeName!=="INPUT"||t.type!=="hidden")&&!e||(t=se(t.nextSibling),t===null))return null;return t}function Pc(t){return t.data==="$?"||t.data==="$~"}function $c(t){return t.data==="$!"||t.data==="$?"&&t.ownerDocument.readyState!=="loading"}function nh(t,e){var a=t.ownerDocument;if(t.data==="$~")t._reactRetry=e;else if(t.data!=="$?"||a.readyState!=="loading")e();else{var l=function(){e(),a.removeEventListener("DOMContentLoaded",l)};a.addEventListener("DOMContentLoaded",l),t._reactRetry=l}}function se(t){for(;t!=null;t=t.nextSibling){var e=t.nodeType;if(e===1||e===3)break;if(e===8){if(e=t.data,e==="$"||e==="$!"||e==="$?"||e==="$~"||e==="&"||e==="F!"||e==="F")break;if(e==="/$"||e==="/&")return null}}return t}var Wc=null;function df(t){t=t.nextSibling;for(var e=0;t;){if(t.nodeType===8){var a=t.data;if(a==="/$"||a==="/&"){if(e===0)return se(t.nextSibling);e--}else a!=="$"&&a!=="$!"&&a!=="$?"&&a!=="$~"&&a!=="&"||e++}t=t.nextSibling}return null}function ff(t){t=t.previousSibling;for(var e=0;t;){if(t.nodeType===8){var a=t.data;if(a==="$"||a==="$!"||a==="$?"||a==="$~"||a==="&"){if(e===0)return t;e--}else a!=="/$"&&a!=="/&"||e++}t=t.previousSibling}return null}function Ig(t,e,a){switch(e=Du(a),t){case"html":if(t=e.documentElement,!t)throw Error(N(452));return t;case"head":if(t=e.head,!t)throw Error(N(453));return t;case"body":if(t=e.body,!t)throw Error(N(454));return t;default:throw Error(N(451))}}function zn(t){for(var e=t.attributes;e.length;)t.removeAttributeNode(e[0]);ir(t)}var de=new Map,mf=new Set;function Au(t){return typeof t.getRootNode=="function"?t.getRootNode():t.nodeType===9?t:t.ownerDocument}var Ve=X.d;X.d={f:ih,r:uh,D:oh,C:ch,L:rh,m:sh,X:fh,S:dh,M:mh};function ih(){var t=Ve.f(),e=ju();return t||e}function uh(t){var e=Gl(t);e!==null&&e.tag===5&&e.type==="form"?Vm(e):Ve.r(t)}var kl=typeof document=="undefined"?null:document;function tp(t,e,a){var l=kl;if(l&&typeof e=="string"&&e){var n=ue(e);n='link[rel="'+t+'"][href="'+n+'"]',typeof a=="string"&&(n+='[crossorigin="'+a+'"]'),mf.has(n)||(mf.add(n),t={rel:t,crossOrigin:a,href:e},l.querySelector(n)===null&&(e=l.createElement("link"),Rt(e,"link",t),Nt(e),l.head.appendChild(e)))}}function oh(t){Ve.D(t),tp("dns-prefetch",t,null)}function ch(t,e){Ve.C(t,e),tp("preconnect",t,e)}function rh(t,e,a){Ve.L(t,e,a);var l=kl;if(l&&t&&e){var n='link[rel="preload"][as="'+ue(e)+'"]';e==="image"&&a&&a.imageSrcSet?(n+='[imagesrcset="'+ue(a.imageSrcSet)+'"]',typeof a.imageSizes=="string"&&(n+='[imagesizes="'+ue(a.imageSizes)+'"]')):n+='[href="'+ue(t)+'"]';var i=n;switch(e){case"style":i=wl(t);break;case"script":i=Xl(t)}de.has(i)||(t=nt({rel:"preload",href:e==="image"&&a&&a.imageSrcSet?void 0:t,as:e},a),de.set(i,t),l.querySelector(n)!==null||e==="style"&&l.querySelector(Fn(i))||e==="script"&&l.querySelector(In(i))||(e=l.createElement("link"),Rt(e,"link",t),Nt(e),l.head.appendChild(e)))}}function sh(t,e){Ve.m(t,e);var a=kl;if(a&&t){var l=e&&typeof e.as=="string"?e.as:"script",n='link[rel="modulepreload"][as="'+ue(l)+'"][href="'+ue(t)+'"]',i=n;switch(l){case"audioworklet":case"paintworklet":case"serviceworker":case"sharedworker":case"worker":case"script":i=Xl(t)}if(!de.has(i)&&(t=nt({rel:"modulepreload",href:t},e),de.set(i,t),a.querySelector(n)===null)){switch(l){case"audioworklet":case"paintworklet":case"serviceworker":case"sharedworker":case"worker":case"script":if(a.querySelector(In(i)))return}l=a.createElement("link"),Rt(l,"link",t),Nt(l),a.head.appendChild(l)}}}function dh(t,e,a){Ve.S(t,e,a);var l=kl;if(l&&t){var n=xl(l).hoistableStyles,i=wl(t);e=e||"default";var u=n.get(i);if(!u){var c={loading:0,preload:null};if(u=l.querySelector(Fn(i)))c.loading=5;else{t=nt({rel:"stylesheet",href:t,"data-precedence":e},a),(a=de.get(i))&&Xr(t,a);var s=u=l.createElement("link");Nt(s),Rt(s,"link",t),s._p=new Promise(function(m,h){s.onload=m,s.onerror=h}),s.addEventListener("load",function(){c.loading|=1}),s.addEventListener("error",function(){c.loading|=2}),c.loading|=4,Wi(u,e,l)}u={type:"stylesheet",instance:u,count:1,state:c},n.set(i,u)}}}function fh(t,e){Ve.X(t,e);var a=kl;if(a&&t){var l=xl(a).hoistableScripts,n=Xl(t),i=l.get(n);i||(i=a.querySelector(In(n)),i||(t=nt({src:t,async:!0},e),(e=de.get(n))&&Zr(t,e),i=a.createElement("script"),Nt(i),Rt(i,"link",t),a.head.appendChild(i)),i={type:"script",instance:i,count:1,state:null},l.set(n,i))}}function mh(t,e){Ve.M(t,e);var a=kl;if(a&&t){var l=xl(a).hoistableScripts,n=Xl(t),i=l.get(n);i||(i=a.querySelector(In(n)),i||(t=nt({src:t,async:!0,type:"module"},e),(e=de.get(n))&&Zr(t,e),i=a.createElement("script"),Nt(i),Rt(i,"link",t),a.head.appendChild(i)),i={type:"script",instance:i,count:1,state:null},l.set(n,i))}}function gf(t,e,a,l){var n=(n=sa.current)?Au(n):null;if(!n)throw Error(N(446));switch(t){case"meta":case"title":return null;case"style":return typeof a.precedence=="string"&&typeof a.href=="string"?(e=wl(a.href),a=xl(n).hoistableStyles,l=a.get(e),l||(l={type:"style",instance:null,count:0,state:null},a.set(e,l)),l):{type:"void",instance:null,count:0,state:null};case"link":if(a.rel==="stylesheet"&&typeof a.href=="string"&&typeof a.precedence=="string"){t=wl(a.href);var i=xl(n).hoistableStyles,u=i.get(t);if(u||(n=n.ownerDocument||n,u={type:"stylesheet",instance:null,count:0,state:{loading:0,preload:null}},i.set(t,u),(i=n.querySelector(Fn(t)))&&!i._p&&(u.instance=i,u.state.loading=5),de.has(t)||(a={rel:"preload",as:"style",href:a.href,crossOrigin:a.crossOrigin,integrity:a.integrity,media:a.media,hrefLang:a.hrefLang,referrerPolicy:a.referrerPolicy},de.set(t,a),i||gh(n,t,a,u.state))),e&&l===null)throw Error(N(528,""));return u}if(e&&l!==null)throw Error(N(529,""));return null;case"script":return e=a.async,a=a.src,typeof a=="string"&&e&&typeof e!="function"&&typeof e!="symbol"?(e=Xl(a),a=xl(n).hoistableScripts,l=a.get(e),l||(l={type:"script",instance:null,count:0,state:null},a.set(e,l)),l):{type:"void",instance:null,count:0,state:null};default:throw Error(N(444,t))}}function wl(t){return'href="'+ue(t)+'"'}function Fn(t){return'link[rel="stylesheet"]['+t+"]"}function ep(t){return nt({},t,{"data-precedence":t.precedence,precedence:null})}function gh(t,e,a,l){t.querySelector('link[rel="preload"][as="style"]['+e+"]")?l.loading=1:(e=t.createElement("link"),l.preload=e,e.addEventListener("load",function(){return l.loading|=1}),e.addEventListener("error",function(){return l.loading|=2}),Rt(e,"link",a),Nt(e),t.head.appendChild(e))}function Xl(t){return'[src="'+ue(t)+'"]'}function In(t){return"script[async]"+t}function pf(t,e,a){if(e.count++,e.instance===null)switch(e.type){case"style":var l=t.querySelector('style[data-href~="'+ue(a.href)+'"]');if(l)return e.instance=l,Nt(l),l;var n=nt({},a,{"data-href":a.href,"data-precedence":a.precedence,href:null,precedence:null});return l=(t.ownerDocument||t).createElement("style"),Nt(l),Rt(l,"style",n),Wi(l,a.precedence,t),e.instance=l;case"stylesheet":n=wl(a.href);var i=t.querySelector(Fn(n));if(i)return e.state.loading|=4,e.instance=i,Nt(i),i;l=ep(a),(n=de.get(n))&&Xr(l,n),i=(t.ownerDocument||t).createElement("link"),Nt(i);var u=i;return u._p=new Promise(function(c,s){u.onload=c,u.onerror=s}),Rt(i,"link",l),e.state.loading|=4,Wi(i,a.precedence,t),e.instance=i;case"script":return i=Xl(a.src),(n=t.querySelector(In(i)))?(e.instance=n,Nt(n),n):(l=a,(n=de.get(i))&&(l=nt({},a),Zr(l,n)),t=t.ownerDocument||t,n=t.createElement("script"),Nt(n),Rt(n,"link",l),t.head.appendChild(n),e.instance=n);case"void":return null;default:throw Error(N(443,e.type))}else e.type==="stylesheet"&&(e.state.loading&4)===0&&(l=e.instance,e.state.loading|=4,Wi(l,a.precedence,t));return e.instance}function Wi(t,e,a){for(var l=a.querySelectorAll('link[rel="stylesheet"][data-precedence],style[data-precedence]'),n=l.length?l[l.length-1]:null,i=n,u=0;u<l.length;u++){var c=l[u];if(c.dataset.precedence===e)i=c;else if(i!==n)break}i?i.parentNode.insertBefore(t,i.nextSibling):(e=a.nodeType===9?a.head:a,e.insertBefore(t,e.firstChild))}function Xr(t,e){t.crossOrigin==null&&(t.crossOrigin=e.crossOrigin),t.referrerPolicy==null&&(t.referrerPolicy=e.referrerPolicy),t.title==null&&(t.title=e.title)}function Zr(t,e){t.crossOrigin==null&&(t.crossOrigin=e.crossOrigin),t.referrerPolicy==null&&(t.referrerPolicy=e.referrerPolicy),t.integrity==null&&(t.integrity=e.integrity)}var Fi=null;function bf(t,e,a){if(Fi===null){var l=new Map,n=Fi=new Map;n.set(a,l)}else n=Fi,l=n.get(a),l||(l=new Map,n.set(a,l));if(l.has(t))return l;for(l.set(t,null),a=a.getElementsByTagName(t),n=0;n<a.length;n++){var i=a[n];if(!(i[Vn]||i[At]||t==="link"&&i.getAttribute("rel")==="stylesheet")&&i.namespaceURI!=="http://www.w3.org/2000/svg"){var u=i.getAttribute(e)||"";u=t+u;var c=l.get(u);c?c.push(i):l.set(u,[i])}}return l}function yf(t,e,a){t=t.ownerDocument||t,t.head.insertBefore(a,e==="title"?t.querySelector("head > title"):null)}function ph(t,e,a){if(a===1||e.itemProp!=null)return!1;switch(t){case"meta":case"title":return!0;case"style":if(typeof e.precedence!="string"||typeof e.href!="string"||e.href==="")break;return!0;case"link":if(typeof e.rel!="string"||typeof e.href!="string"||e.href===""||e.onLoad||e.onError)break;return e.rel==="stylesheet"?(t=e.disabled,typeof e.precedence=="string"&&t==null):!0;case"script":if(e.async&&typeof e.async!="function"&&typeof e.async!="symbol"&&!e.onLoad&&!e.onError&&e.src&&typeof e.src=="string")return!0}return!1}function ap(t){return!(t.type==="stylesheet"&&(t.state.loading&3)===0)}function bh(t,e,a,l){if(a.type==="stylesheet"&&(typeof l.media!="string"||matchMedia(l.media).matches!==!1)&&(a.state.loading&4)===0){if(a.instance===null){var n=wl(l.href),i=e.querySelector(Fn(n));if(i){e=i._p,e!==null&&typeof e=="object"&&typeof e.then=="function"&&(t.count++,t=Tu.bind(t),e.then(t,t)),a.state.loading|=4,a.instance=i,Nt(i);return}i=e.ownerDocument||e,l=ep(l),(n=de.get(n))&&Xr(l,n),i=i.createElement("link"),Nt(i);var u=i;u._p=new Promise(function(c,s){u.onload=c,u.onerror=s}),Rt(i,"link",l),a.instance=i}t.stylesheets===null&&(t.stylesheets=new Map),t.stylesheets.set(a,e),(e=a.state.preload)&&(a.state.loading&3)===0&&(t.count++,a=Tu.bind(t),e.addEventListener("load",a),e.addEventListener("error",a))}}var nc=0;function yh(t,e){return t.stylesheets&&t.count===0&&Ii(t,t.stylesheets),0<t.count||0<t.imgCount?function(a){var l=setTimeout(function(){if(t.stylesheets&&Ii(t,t.stylesheets),t.unsuspend){var i=t.unsuspend;t.unsuspend=null,i()}},6e4+e);0<t.imgBytes&&nc===0&&(nc=62500*Wy());var n=setTimeout(function(){if(t.waitingForImages=!1,t.count===0&&(t.stylesheets&&Ii(t,t.stylesheets),t.unsuspend)){var i=t.unsuspend;t.unsuspend=null,i()}},(t.imgBytes>nc?50:800)+e);return t.unsuspend=a,function(){t.unsuspend=null,clearTimeout(l),clearTimeout(n)}}:null}function Tu(){if(this.count--,this.count===0&&(this.imgCount===0||!this.waitingForImages)){if(this.stylesheets)Ii(this,this.stylesheets);else if(this.unsuspend){var t=this.unsuspend;this.unsuspend=null,t()}}}var zu=null;function Ii(t,e){t.stylesheets=null,t.unsuspend!==null&&(t.count++,zu=new Map,e.forEach(hh,t),zu=null,Tu.call(t))}function hh(t,e){if(!(e.state.loading&4)){var a=zu.get(t);if(a)var l=a.get(null);else{a=new Map,zu.set(t,a);for(var n=t.querySelectorAll("link[data-precedence],style[data-precedence]"),i=0;i<n.length;i++){var u=n[i];(u.nodeName==="LINK"||u.getAttribute("media")!=="not all")&&(a.set(u.dataset.precedence,u),l=u)}l&&a.set(null,l)}n=e.instance,u=n.getAttribute("data-precedence"),i=a.get(u)||l,i===l&&a.set(null,n),a.set(u,n),this.count++,l=Tu.bind(this),n.addEventListener("load",l),n.addEventListener("error",l),i?i.parentNode.insertBefore(n,i.nextSibling):(t=t.nodeType===9?t.head:t,t.insertBefore(n,t.firstChild)),e.state.loading|=4}}var Gn={$$typeof:Be,Provider:null,Consumer:null,_currentValue:qa,_currentValue2:qa,_threadCount:0};function vh(t,e,a,l,n,i,u,c,s){this.tag=1,this.containerInfo=t,this.pingCache=this.current=this.pendingChildren=null,this.timeoutHandle=-1,this.callbackNode=this.next=this.pendingContext=this.context=this.cancelPendingCommit=null,this.callbackPriority=0,this.expirationTimes=Mo(-1),this.entangledLanes=this.shellSuspendCounter=this.errorRecoveryDisabledLanes=this.expiredLanes=this.warmLanes=this.pingedLanes=this.suspendedLanes=this.pendingLanes=0,this.entanglements=Mo(0),this.hiddenUpdates=Mo(null),this.identifierPrefix=l,this.onUncaughtError=n,this.onCaughtError=i,this.onRecoverableError=u,this.pooledCache=null,this.pooledCacheLanes=0,this.formState=s,this.incompleteTransitions=new Map}function lp(t,e,a,l,n,i,u,c,s,m,h,v){return t=new vh(t,e,a,u,s,m,h,v,c),e=1,i===!0&&(e|=24),i=Kt(3,null,null,e),t.current=i,i.stateNode=t,e=yr(),e.refCount++,t.pooledCache=e,e.refCount++,i.memoizedState={element:l,isDehydrated:a,cache:e},xr(i),t}function np(t){return t?(t=bl,t):bl}function ip(t,e,a,l,n,i){n=np(n),l.context===null?l.context=n:l.pendingContext=n,l=fa(e),l.payload={element:a},i=i===void 0?null:i,i!==null&&(l.callback=i),a=ma(t,l,e),a!==null&&(Lt(a,t,e),vn(a,t,e))}function hf(t,e){if(t=t.memoizedState,t!==null&&t.dehydrated!==null){var a=t.retryLane;t.retryLane=a!==0&&a<e?a:e}}function Vr(t,e){hf(t,e),(t=t.alternate)&&hf(t,e)}function up(t){if(t.tag===13||t.tag===31){var e=Ka(t,67108864);e!==null&&Lt(e,t,67108864),Vr(t,67108864)}}function vf(t){if(t.tag===13||t.tag===31){var e=Ft();e=lr(e);var a=Ka(t,e);a!==null&&Lt(a,t,e),Vr(t,e)}}var Ru=!0;function xh(t,e,a,l){var n=M.T;M.T=null;var i=X.p;try{X.p=2,Kr(t,e,a,l)}finally{X.p=i,M.T=n}}function Sh(t,e,a,l){var n=M.T;M.T=null;var i=X.p;try{X.p=8,Kr(t,e,a,l)}finally{X.p=i,M.T=n}}function Kr(t,e,a,l){if(Ru){var n=Fc(l);if(n===null)ac(t,e,l,_u,a),xf(t,l);else if(Eh(n,t,e,a,l))l.stopPropagation();else if(xf(t,l),e&4&&-1<Nh.indexOf(t)){for(;n!==null;){var i=Gl(n);if(i!==null)switch(i.tag){case 3:if(i=i.stateNode,i.current.memoizedState.isDehydrated){var u=Ca(i.pendingLanes);if(u!==0){var c=i;for(c.pendingLanes|=2,c.entangledLanes|=2;u;){var s=1<<31-Wt(u);c.entanglements[1]|=s,u&=~s}Ae(i),(k&6)===0&&(hu=Pt()+500,Wn(0,!1))}}break;case 31:case 13:c=Ka(i,2),c!==null&&Lt(c,i,2),ju(),Vr(i,2)}if(i=Fc(l),i===null&&ac(t,e,l,_u,a),i===n)break;n=i}n!==null&&l.stopPropagation()}else ac(t,e,l,null,a)}}function Fc(t){return t=or(t),Jr(t)}var _u=null;function Jr(t){if(_u=null,t=sl(t),t!==null){var e=jn(t);if(e===null)t=null;else{var a=e.tag;if(a===13){if(t=Tf(e),t!==null)return t;t=null}else if(a===31){if(t=zf(e),t!==null)return t;t=null}else if(a===3){if(e.stateNode.current.memoizedState.isDehydrated)return e.tag===3?e.stateNode.containerInfo:null;t=null}else e!==t&&(t=null)}}return _u=t,null}function op(t){switch(t){case"beforetoggle":case"cancel":case"click":case"close":case"contextmenu":case"copy":case"cut":case"auxclick":case"dblclick":case"dragend":case"dragstart":case"drop":case"focusin":case"focusout":case"input":case"invalid":case"keydown":case"keypress":case"keyup":case"mousedown":case"mouseup":case"paste":case"pause":case"play":case"pointercancel":case"pointerdown":case"pointerup":case"ratechange":case"reset":case"resize":case"seeked":case"submit":case"toggle":case"touchcancel":case"touchend":case"touchstart":case"volumechange":case"change":case"selectionchange":case"textInput":case"compositionstart":case"compositionend":case"compositionupdate":case"beforeblur":case"afterblur":case"beforeinput":case"blur":case"fullscreenchange":case"focus":case"hashchange":case"popstate":case"select":case"selectstart":return 2;case"drag":case"dragenter":case"dragexit":case"dragleave":case"dragover":case"mousemove":case"mouseout":case"mouseover":case"pointermove":case"pointerout":case"pointerover":case"scroll":case"touchmove":case"wheel":case"mouseenter":case"mouseleave":case"pointerenter":case"pointerleave":return 8;case"message":switch(r0()){case Cf:return 2;case Uf:return 8;case nu:case s0:return 32;case Of:return 268435456;default:return 32}default:return 32}}var Ic=!1,ba=null,ya=null,ha=null,Qn=new Map,Ln=new Map,na=[],Nh="mousedown mouseup touchcancel touchend touchstart auxclick dblclick pointercancel pointerdown pointerup dragend dragstart drop compositionend compositionstart keydown keypress keyup input textInput copy cut paste click change contextmenu reset".split(" ");function xf(t,e){switch(t){case"focusin":case"focusout":ba=null;break;case"dragenter":case"dragleave":ya=null;break;case"mouseover":case"mouseout":ha=null;break;case"pointerover":case"pointerout":Qn.delete(e.pointerId);break;case"gotpointercapture":case"lostpointercapture":Ln.delete(e.pointerId)}}function cn(t,e,a,l,n,i){return t===null||t.nativeEvent!==i?(t={blockedOn:e,domEventName:a,eventSystemFlags:l,nativeEvent:i,targetContainers:[n]},e!==null&&(e=Gl(e),e!==null&&up(e)),t):(t.eventSystemFlags|=l,e=t.targetContainers,n!==null&&e.indexOf(n)===-1&&e.push(n),t)}function Eh(t,e,a,l,n){switch(e){case"focusin":return ba=cn(ba,t,e,a,l,n),!0;case"dragenter":return ya=cn(ya,t,e,a,l,n),!0;case"mouseover":return ha=cn(ha,t,e,a,l,n),!0;case"pointerover":var i=n.pointerId;return Qn.set(i,cn(Qn.get(i)||null,t,e,a,l,n)),!0;case"gotpointercapture":return i=n.pointerId,Ln.set(i,cn(Ln.get(i)||null,t,e,a,l,n)),!0}return!1}function cp(t){var e=sl(t.target);if(e!==null){var a=jn(e);if(a!==null){if(e=a.tag,e===13){if(e=Tf(a),e!==null){t.blockedOn=e,ad(t.priority,function(){vf(a)});return}}else if(e===31){if(e=zf(a),e!==null){t.blockedOn=e,ad(t.priority,function(){vf(a)});return}}else if(e===3&&a.stateNode.current.memoizedState.isDehydrated){t.blockedOn=a.tag===3?a.stateNode.containerInfo:null;return}}}t.blockedOn=null}function tu(t){if(t.blockedOn!==null)return!1;for(var e=t.targetContainers;0<e.length;){var a=Fc(t.nativeEvent);if(a===null){a=t.nativeEvent;var l=new a.constructor(a.type,a);yc=l,a.target.dispatchEvent(l),yc=null}else return e=Gl(a),e!==null&&up(e),t.blockedOn=a,!1;e.shift()}return!0}function Sf(t,e,a){tu(t)&&a.delete(e)}function Dh(){Ic=!1,ba!==null&&tu(ba)&&(ba=null),ya!==null&&tu(ya)&&(ya=null),ha!==null&&tu(ha)&&(ha=null),Qn.forEach(Sf),Ln.forEach(Sf)}function Yi(t,e){t.blockedOn===e&&(t.blockedOn=null,Ic||(Ic=!0,xt.unstable_scheduleCallback(xt.unstable_NormalPriority,Dh)))}var Gi=null;function Nf(t){Gi!==t&&(Gi=t,xt.unstable_scheduleCallback(xt.unstable_NormalPriority,function(){Gi===t&&(Gi=null);for(var e=0;e<t.length;e+=3){var a=t[e],l=t[e+1],n=t[e+2];if(typeof l!="function"){if(Jr(l||a)===null)continue;break}var i=Gl(a);i!==null&&(t.splice(e,3),e-=3,Oc(i,{pending:!0,data:n,method:a.method,action:l},l,n))}}))}function Hl(t){function e(s){return Yi(s,t)}ba!==null&&Yi(ba,t),ya!==null&&Yi(ya,t),ha!==null&&Yi(ha,t),Qn.forEach(e),Ln.forEach(e);for(var a=0;a<na.length;a++){var l=na[a];l.blockedOn===t&&(l.blockedOn=null)}for(;0<na.length&&(a=na[0],a.blockedOn===null);)cp(a),a.blockedOn===null&&na.shift();if(a=(t.ownerDocument||t).$$reactFormReplay,a!=null)for(l=0;l<a.length;l+=3){var n=a[l],i=a[l+1],u=n[jt]||null;if(typeof i=="function")u||Nf(a);else if(u){var c=null;if(i&&i.hasAttribute("formAction")){if(n=i,u=i[jt]||null)c=u.formAction;else if(Jr(n)!==null)continue}else c=u.action;typeof c=="function"?a[l+1]=c:(a.splice(l,3),l-=3),Nf(a)}}}function rp(){function t(i){i.canIntercept&&i.info==="react-transition"&&i.intercept({handler:function(){return new Promise(function(u){return n=u})},focusReset:"manual",scroll:"manual"})}function e(){n!==null&&(n(),n=null),l||setTimeout(a,20)}function a(){if(!l&&!navigation.transition){var i=navigation.currentEntry;i&&i.url!=null&&navigation.navigate(i.url,{state:i.getState(),info:"react-transition",history:"replace"})}}if(typeof navigation=="object"){var l=!1,n=null;return navigation.addEventListener("navigate",t),navigation.addEventListener("navigatesuccess",e),navigation.addEventListener("navigateerror",e),setTimeout(a,100),function(){l=!0,navigation.removeEventListener("navigate",t),navigation.removeEventListener("navigatesuccess",e),navigation.removeEventListener("navigateerror",e),n!==null&&(n(),n=null)}}}function Pr(t){this._internalRoot=t}Zu.prototype.render=Pr.prototype.render=function(t){var e=this._internalRoot;if(e===null)throw Error(N(409));var a=e.current,l=Ft();ip(a,l,t,e,null,null)};Zu.prototype.unmount=Pr.prototype.unmount=function(){var t=this._internalRoot;if(t!==null){this._internalRoot=null;var e=t.containerInfo;ip(t.current,2,null,t,null,null),ju(),e[Yl]=null}};function Zu(t){this._internalRoot=t}Zu.prototype.unstable_scheduleHydration=function(t){if(t){var e=Yf();t={blockedOn:null,target:t,priority:e};for(var a=0;a<na.length&&e!==0&&e<na[a].priority;a++);na.splice(a,0,t),a===0&&cp(t)}};var Ef=Df.version;if(Ef!=="19.2.0")throw Error(N(527,Ef,"19.2.0"));X.findDOMNode=function(t){var e=t._reactInternals;if(e===void 0)throw typeof t.render=="function"?Error(N(188)):(t=Object.keys(t).join(","),Error(N(268,t)));return t=a0(e),t=t!==null?Rf(t):null,t=t===null?null:t.stateNode,t};var Ah={bundleType:0,version:"19.2.0",rendererPackageName:"react-dom",currentDispatcherRef:M,reconcilerVersion:"19.2.0"};if(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__!="undefined"&&(rn=__REACT_DEVTOOLS_GLOBAL_HOOK__,!rn.isDisabled&&rn.supportsFiber))try{kn=rn.inject(Ah),$t=rn}catch(t){}var rn;Vu.createRoot=function(t,e){if(!Af(t))throw Error(N(299));var a=!1,l="",n=tg,i=eg,u=ag;return e!=null&&(e.unstable_strictMode===!0&&(a=!0),e.identifierPrefix!==void 0&&(l=e.identifierPrefix),e.onUncaughtError!==void 0&&(n=e.onUncaughtError),e.onCaughtError!==void 0&&(i=e.onCaughtError),e.onRecoverableError!==void 0&&(u=e.onRecoverableError)),e=lp(t,1,!1,null,null,a,l,null,n,i,u,rp),t[Yl]=e.current,kr(t),new Pr(e)};Vu.hydrateRoot=function(t,e,a){if(!Af(t))throw Error(N(299));var l=!1,n="",i=tg,u=eg,c=ag,s=null;return a!=null&&(a.unstable_strictMode===!0&&(l=!0),a.identifierPrefix!==void 0&&(n=a.identifierPrefix),a.onUncaughtError!==void 0&&(i=a.onUncaughtError),a.onCaughtError!==void 0&&(u=a.onCaughtError),a.onRecoverableError!==void 0&&(c=a.onRecoverableError),a.formState!==void 0&&(s=a.formState)),e=lp(t,1,!0,e,a!=null?a:null,l,n,s,i,u,c,rp),e.context=np(null),a=e.current,l=Ft(),l=lr(l),n=fa(l),n.callback=null,ma(a,n,l),a=l,e.current.lanes=a,Zn(e,a),Ae(e),t[Yl]=e.current,kr(t),new Zu(e)};Vu.version="19.2.0"});var mp=he((Ph,fp)=>{"use strict";function dp(){if(!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__=="undefined"||typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE!="function"))try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(dp)}catch(t){console.error(t)}}dp(),fp.exports=sp()});var yp=he(Ku=>{"use strict";var Ch=Symbol.for("react.transitional.element"),Uh=Symbol.for("react.fragment");function bp(t,e,a){var l=null;if(a!==void 0&&(l=""+a),e.key!==void 0&&(l=""+e.key),"key"in e){a={};for(var n in e)n!=="key"&&(a[n]=e[n])}else a=e;return e=a.ref,{$$typeof:Ch,type:t,key:l,ref:e!==void 0?e:null,props:a}}Ku.Fragment=Uh;Ku.jsx=bp;Ku.jsxs=bp});var ei=he((Ih,hp)=>{"use strict";hp.exports=yp()});var iv=Ra(Wl()),Ep=Ra(mp());var D=Ra(Wl());var Th=window.LABEL_SUPABASE_URL||"https://mafonoitqwwztotgigjg.supabase.co",zh=`${Th}/rest/v1`;function Rh(){if(typeof window.getHeaders!="function")throw new Error("Host session not available (window.getHeaders is missing). Sign in again.");return window.getHeaders()}function _h(){try{let t=(localStorage.getItem("access_token")||"").split(".")[1]||"",e=JSON.parse(atob(t.replace(/-/g,"+").replace(/_/g,"/")));return e.sub||e.user_id||null}catch(t){return null}}async function Aa(t,{method:e="GET",body:a,prefer:l}={}){let n={...Rh()};l&&(n.Prefer=l);let i=await fetch(`${zh}${t}`,{method:e,headers:n,body:a===void 0?void 0:JSON.stringify(a)}),u=await i.text(),c=null;try{c=u?JSON.parse(u):null}catch(s){c=u}if(!i.ok){let s=c&&(c.message||c.error_description||c.hint)||`Request failed (${i.status})`,m=new Error(i.status===401?"Session expired \u2014 please sign in again.":s);throw m.status=i.status,m.code=c&&c.code,m}return c}var Ke=(t,e={})=>Aa(`/rpc/${t}`,{method:"POST",body:e}),ti=encodeURIComponent,$r=t=>`eq.${ti(String(t).trim())}`,Wr=t=>({PatientID:t.patient_id,Year:t.year,PatientName:t.patient_name,NationalID:t.date_of_birth,dateOfBirth:t.date_of_birth}),gp={session:{async getUser(){let t=window.currentUser&&window.currentUser.user&&window.currentUser.user.id||_h();if(!t)throw new Error("Not signed in");let e=null;try{let l=await Aa(`/profiles?select=full_name,role&id=eq.${ti(t)}`);e=l&&l[0]}catch(l){}let a=e&&e.role||window.currentUserRole||"user";return{id:t,username:e&&e.full_name||"",fullName:e&&e.full_name||"User",accessLevel:a,role:a,isManager:a==="admin"||a==="manager"}}},medications:{getAll:()=>Ke("lbl_get_medications"),addCustom:async(t,e,a,l,n)=>await Ke("lbl_add_custom_medication",{p_name:t,p_instruction:e,p_active_ingredient:a,p_code:l,p_requires_expiry:n!==!1})},patients:{search:async(t,e)=>{let a=await Aa(`/lbl_patients?select=*&patient_id=${$r(t)}&year=eq.${ti(Number(e))}`);if(!a||!a.length)return{success:!1,message:"Patient not found"};let l=Wr(a[0]);return{success:!0,patient:{...l,fullId:`${l.PatientID}/${l.Year}`}}},getAll:(t=1,e=20,a="")=>Ke("lbl_list_patients",{p_page:t,p_limit:e,p_search:a}),add:async(t,e,a,l=null)=>{let n=String(t!=null?t:"").trim(),i=Number(e);if(!n||!a||!String(a).trim())return{success:!1,message:"Patient ID and Patient Name are required"};if(!Number.isInteger(i))return{success:!1,message:"Year must be a valid number"};try{let u=await Aa("/lbl_patients",{method:"POST",prefer:"return=representation",body:{patient_id:n,year:i,patient_name:String(a).trim(),date_of_birth:l?String(l).trim():null}});return{success:!0,message:"Patient added successfully",patient:Wr(u[0])}}catch(u){return u.status===409||u.code==="23505"?{success:!1,message:`Patient with ID ${n} already exists in year ${i}`}:{success:!1,message:u.message}}},update:async(t,e,a,l=null)=>{if(!a||!String(a).trim())return{success:!1,message:"Patient Name is required"};try{let n=await Aa(`/lbl_patients?patient_id=${$r(t)}&year=eq.${ti(Number(e))}`,{method:"PATCH",prefer:"return=representation",body:{patient_name:String(a).trim(),date_of_birth:l?String(l).trim():null}});return!n||!n.length?{success:!1,message:"Patient not found"}:{success:!0,message:"Patient updated successfully",patient:Wr(n[0])}}catch(n){return{success:!1,message:n.message}}},delete:async(t,e)=>{try{let a=await Aa(`/lbl_patients?patient_id=${$r(t)}&year=eq.${ti(Number(e))}`,{method:"DELETE",prefer:"return=representation"});return!a||!a.length?{success:!1,message:"Patient not found, or you do not have permission to delete patients"}:{success:!0,message:"Patient deleted successfully"}}catch(a){return{success:!1,message:a.message}}}},medicationGroups:{getAll:()=>Ke("lbl_get_groups"),getDetails:async t=>{let e=await Ke("lbl_get_group",{p_group_id:Number(t)});if(!e.success)throw new Error(e.message||"Failed to fetch group details");return e},create:(t,e,a)=>Ke("lbl_save_group",{p_group_id:null,p_name:t,p_description:e,p_drugs:a||[]}),update:(t,e,a,l)=>Ke("lbl_save_group",{p_group_id:Number(t),p_name:e,p_description:a,p_drugs:l||[]}),delete:t=>Ke("lbl_delete_group",{p_group_id:Number(t)})},admin:{getUsers:async()=>[],addUser:async()=>{throw new Error("Users are managed in the main system (\u0625\u062F\u0627\u0631\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645\u064A\u0646).")},updateUser:async()=>{throw new Error("Users are managed in the main system (\u0625\u062F\u0627\u0631\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645\u064A\u0646).")},deleteUser:async()=>{throw new Error("Users are managed in the main system (\u0625\u062F\u0627\u0631\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645\u064A\u0646).")},getStatistics:()=>Ke("lbl_statistics"),getAuditLogs:async(t=1,e=50)=>gp.audit.getLogs(t,e)},audit:{logPrint:async t=>{try{return await Aa("/lbl_printed_labels_audit",{method:"POST",body:{patient_id:t.patientId==null?null:String(t.patientId),patient_year:t.patientYear==null||t.patientYear===""?null:Number(t.patientYear),patient_name:t.patientName,drug_name:t.drugName,instruction_text:t.instructionText,printed_by:t.printedBy,expiry_date:t.expiryDate||null}}),{success:!0}}catch(e){return console.warn("Audit log write failed:",e.message),{success:!1,message:e.message}}},getLogs:async(t=1,e=100)=>{let a=(t-1)*e,l=await Aa(`/lbl_printed_labels_audit?select=*&order=print_datetime.desc&limit=${e}&offset=${a}`);return{logs:l||[],total:(l||[]).length}}}},rt=gp;var pp="data:image/png;base64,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";var o=Ra(ei()),Oh=(t,e)=>`${t.DrugName||""}-${t.Instruction||""}-${t.active_ingredient||""}-${t.requires_expiry_date}-${e}`,vp=(0,D.memo)(({medication:t,patients:e,addToBasket:a,doesNotRequireExpiry:l,isGroup:n=!1,onAddGroup:i})=>{let u=l(t.requires_expiry_date);return(0,o.jsxs)("div",{className:`medication-item ${u?"no-expiry-required":""} ${n?"group-item":""}`,children:[(0,o.jsxs)("div",{className:"medication-info",children:[(0,o.jsxs)("div",{style:{display:"flex",alignItems:"center",gap:"10px"},children:[n?(0,o.jsx)("span",{style:{backgroundColor:"#4a6fa5",color:"white",padding:"2px 8px",borderRadius:"10px",fontSize:"11px",fontWeight:"bold"},children:"\u{1F4CB} GROUP"}):null,(0,o.jsx)("strong",{children:t.DrugName})]}),!n&&(0,o.jsx)("p",{children:t.Instruction}),n?(0,o.jsxs)("div",{style:{marginTop:"5px"},children:[(0,o.jsxs)("small",{style:{color:"#4a6fa5",fontWeight:"bold"},children:[t.drugCount||0," medications in this protocol"]}),t.description&&(0,o.jsx)("p",{style:{fontSize:"12px",color:"#666",marginTop:"3px"},children:t.description})]}):(0,o.jsxs)(o.Fragment,{children:[t.active_ingredient&&(0,o.jsxs)("small",{style:{color:"#666",fontStyle:"italic"},children:["\u0627\u0644\u0645\u0627\u062F\u0629 \u0627\u0644\u0641\u0639\u0627\u0644\u0629: ",t.active_ingredient]}),t.InternationalCode&&(0,o.jsxs)("small",{children:["Barcode: ",t.InternationalCode]}),u&&(0,o.jsx)("small",{style:{color:"#6c757d",fontStyle:"italic",display:"block",marginTop:"5px"},children:"\u{1F4DD} No expiry date required on label"})]})]}),n?(0,o.jsx)("button",{onClick:()=>i(t),disabled:!e,style:{backgroundColor:"#4a6fa5",borderColor:"#4a6fa5"},children:"Add Group to Basket"}):(0,o.jsx)("button",{onClick:()=>a(t),disabled:!e,children:"Add to Basket"})]})}),qh=(0,D.memo)(({item:t,updateMedicationQuantity:e,handleExpiryMonthChange:a,handleExpiryYearChange:l,removeFromBasket:n,requiresExpiry:i,months:u,years:c})=>{let s=i(t.requiresExpiryDate);return(0,o.jsxs)("div",{className:`basket-item ${s?"":"no-expiry-required"}`,children:[(0,o.jsxs)("div",{className:"basket-info",children:[(0,o.jsxs)("div",{style:{display:"flex",alignItems:"center",gap:"8px"},children:[(0,o.jsx)("strong",{children:t.DrugName}),t.fromGroup&&(0,o.jsxs)("span",{style:{fontSize:"10px",backgroundColor:"#e8f4fd",color:"#4a6fa5",padding:"2px 6px",borderRadius:"10px",fontWeight:"bold"},children:["From: ",t.fromGroup]})]}),(0,o.jsx)("p",{children:t.InstructionText}),(0,o.jsxs)("div",{className:"quantity-input",children:[(0,o.jsx)("label",{children:"Number of Labels:"}),(0,o.jsx)("input",{type:"number",min:"1",max:"10",value:t.printQuantity||1,onChange:m=>e(t.TempID,m.target.value),style:{width:"60px",marginLeft:"10px",padding:"5px"}})]}),s?(0,o.jsxs)("div",{className:"expiry-input",children:[(0,o.jsx)("label",{children:"Expiry Date:"}),(0,o.jsxs)("div",{style:{display:"flex",gap:"10px",alignItems:"center",marginTop:"5px"},children:[(0,o.jsxs)("select",{value:t.expiryMonth||"",onChange:m=>a(t.TempID,m.target.value),style:{padding:"5px",minWidth:"100px"},children:[(0,o.jsx)("option",{value:"",children:"Select Month"}),u.map(m=>(0,o.jsx)("option",{value:m.value,children:m.label},m.value))]}),(0,o.jsxs)("select",{value:t.expiryYear||"",onChange:m=>l(t.TempID,m.target.value),style:{padding:"5px",minWidth:"80px"},children:[(0,o.jsx)("option",{value:"",children:"Select Year"}),c.map(m=>(0,o.jsx)("option",{value:m.value,children:m.label},m.value))]}),t.expiryDate&&(0,o.jsxs)("span",{style:{fontSize:"0.8em",color:"green",fontWeight:"bold"},children:["\u2713 ",t.expiryDate]})]})]}):(0,o.jsx)("div",{className:"expiry-info",style:{marginTop:"10px",padding:"5px",backgroundColor:"#f0f0f0",borderRadius:"5px"},children:(0,o.jsx)("small",{style:{color:"#666",fontStyle:"italic"},children:'\u{1F4DD} No expiry date required - Will show "On The Item"'})})]}),(0,o.jsx)("button",{onClick:()=>n(t.TempID),className:"remove-btn",children:"\u274C"})]},t.TempID)}),xp=(t,e)=>{let[a,l]=(0,D.useState)(t);return(0,D.useEffect)(()=>{let n=setTimeout(()=>{l(t)},e);return()=>{clearTimeout(n)}},[t,e]),a};function Bh(){var Ss;let[t,e]=(0,D.useState)(null),[,a]=(0,D.useState)([]),[l,n]=(0,D.useState)([]),[i,u]=(0,D.useState)([]),[c,s]=(0,D.useState)(null),[m,h]=(0,D.useState)(""),[v,b]=(0,D.useState)(""),[y,A]=(0,D.useState)({username:"",password:""}),[_,L]=(0,D.useState)(""),[g,f]=(0,D.useState)(!1),[p,x]=(0,D.useState)([]),[R,H]=(0,D.useState)("medications"),[T,C]=(0,D.useState)("drugs"),[q,Y]=(0,D.useState)(!1),[Z,Pa]=(0,D.useState)({drugName:"",instructionText:"",activeIngredient:"",internationalCode:"",requiresExpiryDate:!0}),[Ju,Fr]=(0,D.useState)(!1),[Ap,Ir]=(0,D.useState)(!1),[ts,es]=(0,D.useState)([]),[Tp,Pu]=(0,D.useState)(!1),[gt,as]=(0,D.useState)({patientId:"",year:new Date().getFullYear().toString().slice(-2),patientName:"",dateOfBirth:""}),[$a,$u]=(0,D.useState)(""),[fe,zp]=(0,D.useState)({page:1,totalPages:1,total:0}),[ct,Zl]=(0,D.useState)(null),[Ta,Rp]=(0,D.useState)(!1),[ls,ns]=(0,D.useState)(null),ai=(0,D.useCallback)(async()=>{try{let r=await rt.session.getUser();e(r),Rp(r.isManager),ns(null)}catch(r){ns(r.message||"Could not identify the signed-in user")}},[]);(0,D.useEffect)(()=>{ai();let r=()=>ai();return window.addEventListener("labelprinting:open",r),()=>window.removeEventListener("labelprinting:open",r)},[ai]);let[_p,is]=(0,D.useState)(!1),[Hh,Mp]=(0,D.useState)([]),[Cp,Wu]=(0,D.useState)(!1),[_t,us]=(0,D.useState)({username:"",password:"",fullName:"",accessLevel:"user",isActive:!0}),[W,li]=(0,D.useState)(null),[qt,Fu]=(0,D.useState)({}),[os,Iu]=(0,D.useState)([]),[ye,Wa]=(0,D.useState)("dashboard"),[Xt,to]=(0,D.useState)([]),[Up,cs]=(0,D.useState)(!1),[Op,eo]=(0,D.useState)(!1),[Bt,Vl]=(0,D.useState)({groupName:"",description:"",drugs:[]}),[F,Je]=(0,D.useState)(null),[rs,Kl]=(0,D.useState)(!1),[Te,ss]=(0,D.useState)(null),[ni,ao]=(0,D.useState)([]),[ii,lo]=(0,D.useState)(""),[ds,ui]=(0,D.useState)(""),no=xp(m,300),io=xp(ds,300),qp=(0,D.useMemo)(()=>Array.from({length:12},(r,d)=>({value:(d+1).toString().padStart(2,"0"),label:`${(d+1).toString().padStart(2,"0")} - ${new Date(2e3,d).toLocaleString("en",{month:"long"})}`})),[]),Bp=(0,D.useMemo)(()=>Array.from({length:25},(r,d)=>({value:(d+26).toString(),label:`20${(d+26).toString()}`})),[]),me=(0,D.useCallback)(r=>{if(r==null)return!0;if(typeof r=="boolean")return r;if(typeof r=="number")return r!==0;if(typeof r=="string"){let d=r.toLowerCase().trim();return!(d==="false"||d==="0"||d==="no"||d==="n")}return!0},[]),oi=(0,D.useCallback)(r=>!me(r),[me]),wp=!0,Hp=Ta||(t==null?void 0:t.accessLevel)==="manager",Yp=Ta,Gp=Ta,uo=(0,D.useMemo)(()=>{if(!no.trim())return l;let r=no.trim().toLowerCase();return l.filter(d=>{let S=(d.DrugName||"").toLowerCase(),E=(d.active_ingredient||"").toLowerCase(),z=(d.Instruction||"").toLowerCase();return S.includes(r)||E.includes(r)||z.includes(r)})},[l,no]),ci=(0,D.useMemo)(()=>{if(!v.trim())return Xt;let r=v.trim().toLowerCase();return Xt.filter(d=>{let S=(d.groupName||"").toLowerCase(),E=(d.description||"").toLowerCase();return S.includes(r)||E.includes(r)})},[Xt,v]),Qp=(0,D.useMemo)(()=>i.reduce((r,d)=>r+(d.printQuantity||1),0),[i]),fs=(0,D.useMemo)(()=>i.filter(r=>me(r.requiresExpiryDate)),[i,me]),Lp=(0,D.useMemo)(()=>i.filter(r=>me(r.requiresExpiryDate)&&!r.expiryDate),[i,me]),ri=(0,D.useCallback)(()=>{try{let r=JSON.parse(localStorage.getItem("medicationAuditLogs")||"[]");x(r)}catch(r){console.error("Error loading local audit logs:",r)}},[]),ms=(0,D.useCallback)(()=>{try{let r=localStorage.getItem("medicationBasket");if(r){let d=JSON.parse(r);u(d)}}catch(r){console.error("Error loading basket:",r),u([])}},[]),za=(0,D.useCallback)(async()=>{try{let r=localStorage.getItem("cachedMedicationGroups"),d=localStorage.getItem("cachedMedicationGroupsTime");if(r&&d&&Date.now()-parseInt(d)<3e4){to(JSON.parse(r));return}let S=await rt.medicationGroups.getAll();to(S||[]),localStorage.setItem("cachedMedicationGroups",JSON.stringify(S||[])),localStorage.setItem("cachedMedicationGroupsTime",Date.now().toString())}catch(r){console.error("\u274C Error loading medication groups:",r),to([])}},[]),Jl=(0,D.useCallback)(async()=>{try{let r=localStorage.getItem("cachedAvailableDrugs"),d=localStorage.getItem("cachedAvailableDrugsTime");if(r&&d&&Date.now()-parseInt(d)<6e4){ao(JSON.parse(r));return}let S=await rt.medications.getAll(),E=new Map;S.forEach(V=>{let j=`${V.DrugName||""}-${V.Instruction||""}-${V.requires_expiry_date}`;E.has(j)||E.set(j,V)});let z=Array.from(E.values());localStorage.setItem("cachedAvailableDrugs",JSON.stringify(z)),localStorage.setItem("cachedAvailableDrugsTime",Date.now().toString()),ao(z||[])}catch(r){console.error("Error loading drugs for group:",r),ao([])}},[]),si=async()=>{cs(!0),Promise.all([za(),Jl()]).catch(r=>{console.error("Error loading groups:",r)})},jp=()=>{cs(!1),Je(null),lo("")},gs=()=>{Vl({groupName:"",description:"",drugs:[]}),Je(null),eo(!0),ui("")},di=()=>{eo(!1),Je(null),ui("")},ps=(r,d)=>{F?Je(S=>({...S,[r]:d})):Vl(S=>({...S,[r]:d}))},kp=r=>{let d=`${r.DrugID||r.id}-${r.DrugName||""}-${r.Instruction||""}`;F?F.drugs.some(E=>`${E.DrugID||E.id}-${E.DrugName||""}-${E.Instruction||""}`===d)?alert(`"${r.DrugName}" with instruction "${r.Instruction||"No instruction"}" is already added to this protocol.`):Je(E=>({...E,drugs:[...E.drugs,{...r,defaultQuantity:1,requires_expiry_date:r.requires_expiry_date,Instruction:r.Instruction||"",uniqueId:d}]})):Bt.drugs.some(E=>`${E.DrugID||E.id}-${E.DrugName||""}-${E.Instruction||""}`===d)?alert(`"${r.DrugName}" with instruction "${r.Instruction||"No instruction"}" is already added to this protocol.`):Vl(E=>({...E,drugs:[...E.drugs,{...r,defaultQuantity:1,requires_expiry_date:r.requires_expiry_date,Instruction:r.Instruction||"",uniqueId:d}]}))},Xp=r=>{F?Je(d=>({...d,drugs:d.drugs.filter(S=>S.uniqueId!==r)})):Vl(d=>({...d,drugs:d.drugs.filter(S=>S.uniqueId!==r)}))},Zp=(r,d)=>{let S=Math.max(1,Math.min(10,parseInt(d)||1));F?Je(E=>({...E,drugs:E.drugs.map(z=>z.uniqueId===r?{...z,defaultQuantity:S}:z)})):Vl(E=>({...E,drugs:E.drugs.map(z=>z.uniqueId===r?{...z,defaultQuantity:S}:z)}))},Vp=async()=>{if(!Bt.groupName.trim()){alert("Please enter a group name");return}if(Bt.drugs.length===0){alert("Please add at least one medication to the group");return}try{let r=await rt.medicationGroups.create(Bt.groupName,Bt.description||"",Bt.drugs.map(d=>({drugId:d.DrugID||d.id,defaultQuantity:d.defaultQuantity||1,instruction:d.Instruction||""})));if(!r.success){alert(r.message||"Error saving medication group");return}alert("Medication group saved successfully!"),di(),localStorage.removeItem("cachedMedicationGroups"),za()}catch(r){console.error("Error saving medication group:",r),alert("Error saving medication group: "+r.message)}},Kp=async()=>{if(!F.groupName.trim()){alert("Please enter a group name");return}if(F.drugs.length===0){alert("Please add at least one medication to the group");return}try{let r=await rt.medicationGroups.update(F.groupId,F.groupName,F.description||"",F.drugs.map(d=>({drugId:d.DrugID||d.id,defaultQuantity:d.defaultQuantity||1,instruction:d.Instruction||""})));if(!r.success){alert(r.message||"Error updating medication group");return}alert("Medication group updated successfully!"),di(),localStorage.removeItem("cachedMedicationGroups"),za()}catch(r){console.error("Error updating medication group:",r),alert("Error updating medication group: "+r.message)}},Jp=async r=>{if(window.confirm(`Are you sure you want to delete group: "${r.groupName}"?

This will not delete the individual medications, only the group template.`))try{let d=await rt.medicationGroups.delete(r.groupId);if(!d.success){alert(d.message||"Error deleting group");return}alert("Group deleted successfully!"),localStorage.removeItem("cachedMedicationGroups"),za()}catch(d){console.error("Error deleting group:",d),alert("Error deleting group: "+d.message)}},Pp=async r=>{try{let d=await rt.medicationGroups.getDetails(r.groupId),S=d;if(d&&d.group&&(S=d.group),!S){alert("Could not load group details");return}ss(S),Kl(!0)}catch(d){console.error("Error loading group details:",d),console.error("Error stack:",d.stack),alert("Error loading group details: "+d.message)}},oo=async r=>{if(!c){alert("Please search and select a patient first!");return}try{r.groupName;let S=await(await fetch(`/medication-groups/${r.groupId}`)).json(),z=(S.group||S).drugs||[];if(`${z.length}`,z.length===0){alert(`This group "${r.groupName}" contains no medications.`);return}let V=z.map((it,Fa)=>{Fa+1,`${it.drugName}`,it.requiresExpiryDate,it.requiresExpiryDate,it.requires_expiry_date;let $e=!0,wt=it.requiresExpiryDate!==void 0?it.requiresExpiryDate:it.requires_expiry_date!==void 0?it.requires_expiry_date:it.requiresExpiry;return wt===0||wt==="0"||wt===!1||wt==="false"?$e=!1:wt===1||wt==="1"||wt===!0||wt==="true"?$e=!0:$e=me(wt),`${it.drugName}${$e}`,{TempID:`${Date.now()}-${Math.random().toString(36).substr(2,9)}-${Fa}`,DrugName:it.drugName||it.DrugName||"Unknown Drug",InstructionText:it.instruction||it.Instruction||it.InstructionText||"Take as directed",printQuantity:it.defaultQuantity||1,expiryDate:"",expiryMonth:"",expiryYear:"",requiresExpiryDate:$e,fromGroup:r.groupName,_debug:{originalValue:wt,type:typeof wt,processed:$e}}});V.forEach((it,Fa)=>{Fa+1,`${it.DrugName}${it.requiresExpiryDate}`});let j=[...i,...V];u(j),localStorage.setItem("medicationBasket",JSON.stringify(j)),alert(`\u2705 Added "${r.groupName}" group to basket (${V.length} medications)`),rs&&Kl(!1)}catch(d){console.error("\u274C Error adding group to basket:",d),console.error("\u274C Error stack:",d.stack),alert("Error adding group to basket: "+d.message)}},$p=async r=>{try{let S=((await rt.medicationGroups.getDetails(r.groupId)).drugs||[]).map(E=>({...E,defaultQuantity:E.defaultQuantity||1,uniqueId:`${E.DrugID||E.id}-${E.DrugName||""}-${E.Instruction||""}`,Instruction:E.Instruction||""}));Je({...r,groupName:r.groupName,description:r.description||"",drugs:S}),eo(!0),ui(""),ni.length===0&&await Jl()}catch(d){console.error("Error loading group for editing:",d),alert("Error loading group for editing: "+d.message)}},co=(0,D.useCallback)(async()=>{try{let r=await rt.medications.getAll();a(r||[]);let d=new Map;r.forEach((z,V)=>{let j=`${z.DrugName||""}-${z.Instruction||""}-${z.active_ingredient||""}-${z.requires_expiry_date}-${z.InternationalCode||""}`;d.has(j)||d.set(j,{...z,originalIndex:V})});let S=Array.from(d.values()),E=S.filter(z=>oi(z.requires_expiry_date)).length;`${S.length}`,`${E}`,n(S||[])}catch(r){console.error("\u274C Error loading medications:",r),n([])}},[oi]);(0,D.useEffect)(()=>{co(),ri(),ms(),Promise.all([za(),Jl()]).catch(r=>{console.error("Error loading initial data:",r)})},[co,ri,ms,za,Jl]);let bs=(0,D.useCallback)(r=>{if(!c){alert("Please search and select a patient first!");return}r.DrugName,r.requires_expiry_date,r.requires_expiry_date;let d=g&&_?_:r.Instruction,S=!0,E=r.requires_expiry_date;E===0||E==="0"||E===!1||E==="false"?S=!1:S=!0;let z={TempID:Date.now().toString()+Math.random().toString(36).substr(2,9),DrugName:r.DrugName,InstructionText:d,printQuantity:1,expiryDate:"",expiryMonth:"",expiryYear:"",requiresExpiryDate:S},V=[...i,z];u(V),localStorage.setItem("medicationBasket",JSON.stringify(V)),g&&(L(""),f(!1)),alert(`Added ${r.DrugName} to basket`)},[c,g,_,i]),Wp=(0,D.useCallback)((r,d)=>{let S=Math.max(1,Math.min(10,parseInt(d)||1));u(z=>z.map(V=>V.TempID===r?{...V,printQuantity:S}:V));let E=i.map(z=>z.TempID===r?{...z,printQuantity:S}:z);localStorage.setItem("medicationBasket",JSON.stringify(E))},[i]),Fp=(0,D.useCallback)((r,d)=>{u(S=>S.map(E=>{if(E.TempID===r){let z=d&&E.expiryYear?`${d}/${E.expiryYear}`:"";return{...E,expiryMonth:d,expiryDate:z}}return E}))},[]),Ip=(0,D.useCallback)((r,d)=>{u(S=>S.map(E=>{if(E.TempID===r){let z=E.expiryMonth&&d?`${E.expiryMonth}/${d}`:"";return{...E,expiryYear:d,expiryDate:z}}return E}))},[]),tb=(0,D.useCallback)(r=>{let d=i.filter(S=>S.TempID!==r);u(d),localStorage.setItem("medicationBasket",JSON.stringify(d))},[i]),eb=(0,D.useCallback)(()=>{if(i.length===0){alert("Basket is already empty");return}window.confirm(`Are you sure you want to clear ALL medications from the basket?

This will remove all items and their settings (quantity, expiry dates).`)&&(u([]),localStorage.removeItem("medicationBasket"),alert("Basket cleared successfully"))},[i.length]),ab=()=>{if(i.length===0){alert("Basket is empty");return}let r=i.map(d=>({...d,TempID:Date.now().toString()+Math.random().toString(36).substr(2,9)}));u(r),localStorage.setItem("medicationBasket",JSON.stringify(r)),alert(`Created a copy of ${i.length} basket items. You can now modify them independently.`)},lb=()=>{if(i.length===0){alert("Basket is empty");return}if(window.confirm("Reset all expiry dates in the basket? This will clear month/year selections for all items.")){let r=i.map(d=>({...d,expiryDate:"",expiryMonth:"",expiryYear:""}));u(r),localStorage.setItem("medicationBasket",JSON.stringify(r)),alert("All expiry dates have been reset")}},nb=async(r,d)=>{if(!r||!d){alert("Please enter both Patient ID and Year");return}try{let S=await rt.patients.search(r,d);if(!S.success||!S.patient){alert(S.message||"Patient not found"),s(null);return}s({...S.patient,fullId:S.fullId||`${S.patient.PatientID}/${S.patient.Year}`})}catch(S){alert("Error searching patient: "+S.message),s(null)}},ib=()=>{if(!c){alert("No patient is currently selected");return}window.confirm(`Clear current patient (${c.PatientName}) but keep basket items for next patient?`)&&(s(null),alert("Patient cleared. Basket items preserved. Search for a new patient."))},Pe=async(r=1,d="")=>{try{let S=await rt.patients.getAll(r,20,d);es(S.patients||[]),zp({page:S.page||r,totalPages:S.totalPages||1,total:S.total||0})}catch(S){console.error("Error loading patients:",S),es([])}},ys=()=>{Ir(!0),Pe(),H("medications")},hs=()=>{Ir(!1),$u(""),Zl(null)},ub=()=>{as({patientId:"",year:new Date().getFullYear().toString().slice(-2),patientName:"",dateOfBirth:""}),Zl(null),Pu(!0)},fi=()=>{Pu(!1),Zl(null)},mi=(r,d)=>{ct?Zl(S=>({...S,[r]:d})):as(S=>({...S,[r]:d}))},ob=async()=>{if(!gt.patientId||!gt.year||!gt.patientName){alert("Please fill in all required fields (Patient ID, Year, and Patient Name)");return}try{let r=await rt.patients.add(gt.patientId,gt.year,gt.patientName,gt.dateOfBirth||null);if(!r.success){alert(r.message||"Error adding patient");return}alert("Patient added successfully!"),fi(),Pe(),s({PatientID:gt.patientId,Year:gt.year,PatientName:gt.patientName,NationalID:gt.dateOfBirth,fullId:`${gt.patientId}/${gt.year}`})}catch(r){console.error("Error adding patient:",r),alert("Error adding patient: "+r.message)}},cb=r=>{Zl({...r,dateOfBirth:r.NationalID||""}),Pu(!0)},rb=async()=>{if(!ct.PatientName){alert("Patient Name is required");return}try{let r=await rt.patients.update(ct.PatientID,ct.Year,ct.PatientName,ct.dateOfBirth);if(!r.success){alert(r.message||"Error updating patient");return}alert("Patient updated successfully!"),fi(),Pe(),c&&c.PatientID===ct.PatientID&&c.Year===ct.Year&&s(d=>({...d,PatientName:ct.PatientName,NationalID:ct.dateOfBirth}))}catch(r){console.error("Error updating patient:",r),alert("Error updating patient: "+r.message)}},sb=async r=>{if(window.confirm(`Are you sure you want to delete patient: ${r.PatientName} (ID: ${r.PatientID}/${r.Year})?`))try{let d=await rt.patients.delete(r.PatientID,r.Year);if(!d.success){alert(d.message||"Error deleting patient");return}alert("Patient deleted successfully!"),Pe(),c&&c.PatientID===r.PatientID&&c.Year===r.Year&&s(null)}catch(d){console.error("Error deleting patient:",d),alert("Error deleting patient: "+d.message)}},db=r=>{s({...r,fullId:`${r.PatientID}/${r.Year}`}),hs(),alert(`Patient selected: ${r.PatientName}`)},fb=r=>{r.preventDefault(),Pe(1,$a)},mb=()=>{$u(""),Pe(1,"")},gb=r=>{r.preventDefault();let d=new FormData(r.target),S=d.get("patientId"),E=d.get("year");nb(S,E)},Pl=(0,D.useCallback)((r,d)=>{Pa(S=>({...S,[r]:d}))},[]),vs=()=>{Pa({drugName:"",instructionText:"",activeIngredient:"",internationalCode:"",requiresExpiryDate:!0}),Y(!0),Fr(!1)},pb=()=>{Pa({drugName:"",instructionText:"",activeIngredient:"",internationalCode:"",requiresExpiryDate:!0}),Y(!0),Fr(!0)},gi=()=>{Y(!1),Pa({drugName:"",instructionText:"",activeIngredient:"",internationalCode:"",requiresExpiryDate:!0})},bb=async()=>{if(!Z.drugName.trim()){alert("Please enter a drug name");return}if(!c){alert("Please search and select a patient first!");return}try{let r=Z.requiresExpiryDate,d=document.querySelector(".save-custom-drug-btn");d&&(d.disabled=!0,d.textContent="Saving...");let S=await rt.medications.addCustom(Z.drugName.trim(),Z.instructionText.trim()||"Take as directed",Z.activeIngredient.trim()||"",Z.internationalCode.trim()||"",r);if(!S.success){alert(S.message||"Error saving custom drug");return}let E={TempID:Date.now().toString()+Math.random().toString(36).substr(2,9),DrugName:Z.drugName,InstructionText:Z.instructionText||"Take as directed",printQuantity:1,expiryDate:"",expiryMonth:"",expiryYear:"",requiresExpiryDate:r},z=[...i,E];u(z),localStorage.setItem("medicationBasket",JSON.stringify(z)),localStorage.removeItem("cachedAvailableDrugs"),setTimeout(()=>{co(),Jl()},100),gi(),alert("Custom drug added successfully!")}catch(r){console.error("\u274C Error saving custom drug:",r),alert("Error saving custom drug: "+(r.message||"Unknown error"))}finally{let r=document.querySelector(".save-custom-drug-btn");r&&(r.disabled=!1,r.textContent="\u{1F4BE} Save to Database & Add to Basket")}},yb=async()=>{if(!Z.drugName.trim()){alert("Please enter a drug name");return}if(!c){alert("Please search and select a patient first!");return}try{let r=Z.requiresExpiryDate,d={TempID:Date.now().toString()+Math.random().toString(36).substr(2,9),DrugName:Z.drugName,InstructionText:Z.instructionText||"Take as directed",printQuantity:1,expiryDate:"",expiryMonth:"",expiryYear:"",requiresExpiryDate:r},S=[...i,d];u(S),localStorage.setItem("medicationBasket",JSON.stringify(S)),gi(),alert(`Added "${Z.drugName}" to basket successfully!`)}catch(r){console.error("Error adding custom drug to basket:",r),alert("Error adding custom drug to basket: "+r.message)}},xs=async()=>{is(!0),await pi(),await ro(),await vb()},hb=()=>{is(!1),Wa("dashboard")},pi=async()=>{try{let r=await rt.admin.getUsers();Mp(r||[])}catch(r){console.error("Error loading users:",r)}},ro=async()=>{try{let r=await rt.admin.getStatistics();Fu(r&&typeof r=="object"?{totalUsers:r.totalUsers||0,totalMedications:r.totalMedications||0,totalPatients:r.totalPatients||0,totalMedicationGroups:r.totalMedicationGroups||0,auditLogsCount:r.auditLogCount||0,systemStatus:r.systemStatus||"Online",lastUpdated:new Date().toISOString()}:{totalUsers:0,totalMedications:0,totalPatients:0,totalMedicationGroups:0,auditLogsCount:0,systemStatus:"Online",lastUpdated:new Date().toISOString()})}catch(r){console.error("Error loading statistics:",r),Fu({totalUsers:0,totalMedications:0,totalPatients:0,totalMedicationGroups:0,auditLogsCount:0,systemStatus:"Online",lastUpdated:new Date().toISOString()})}},vb=async()=>{try{try{let{logs:S}=await rt.audit.getLogs(1,20);Iu((S||[]).map(E=>({id:E.audit_id,timestamp:E.print_datetime,patientName:E.patient_name,drugName:E.drug_name,printedBy:E.printed_by,fromGroup:null})));return}catch(S){console.warn("Falling back to local activity log:",S.message)}let d=JSON.parse(localStorage.getItem("medicationAuditLogs")||"[]").slice(-20).reverse();Iu(d)}catch(r){console.error("Error loading activities:",r),Iu([])}},Yh=()=>{us({username:"",password:"",fullName:"",accessLevel:"user",isActive:!0}),li(null),Wu(!0)},bi=()=>{Wu(!1),li(null)},$l=(r,d)=>{W?li(S=>({...S,[r]:d})):us(S=>({...S,[r]:d}))},xb=async()=>{if(!_t.username||!_t.password||!_t.fullName){alert("Please fill in all required fields (Username, Password, and Full Name)");return}try{let r=await rt.admin.addUser(_t.username,_t.password,_t.fullName,_t.accessLevel,_t.isActive);if(!r.success){alert(r.message||"Error adding user");return}alert("User added successfully!"),bi(),pi()}catch(r){console.error("Error adding user:",r),alert("Error adding user: "+r.message)}},Gh=r=>{li({...r}),Wu(!0)},Sb=async()=>{if(!W.UserName||!W.FullName){alert("Username and Full Name are required");return}try{let r=await rt.admin.updateUser(W.UserID,W.UserName,W.FullName,W.AccessLevel,W.IsActive,W.Password||void 0);if(!r.success){alert(r.message||"Error updating user");return}alert("User updated successfully!"),bi(),pi()}catch(r){console.error("Error updating user:",r),alert("Error updating user: "+r.message)}},Qh=async r=>{if(window.confirm(`Are you sure you want to delete user: ${r.FullName} (${r.UserName})?`))try{let d=await rt.admin.deleteUser(r.UserID);if(!d.success){alert(d.message||"Error deleting user");return}alert("User deleted successfully!"),pi()}catch(d){console.error("Error deleting user:",d),alert("Error deleting user: "+d.message)}},Nb=()=>pp,Eb=async()=>{try{let r=new Date().toISOString(),d=Date.now().toString(),S=i.map((V,j)=>({id:`${d}-${j}`,timestamp:r,printSessionId:d,patientId:c.PatientID,patientYear:c.Year,patientName:c.PatientName,drugName:V.DrugName,instructionText:V.InstructionText,printedBy:t.fullName,expiryDate:V.expiryDate,requiresExpiryDate:V.requiresExpiryDate,printQuantity:V.printQuantity||1,status:"printed",basketPreserved:!0,fromGroup:V.fromGroup||null})),z=[...JSON.parse(localStorage.getItem("medicationAuditLogs")||"[]"),...S];return localStorage.setItem("medicationAuditLogs",JSON.stringify(z)),x(z),S}catch(r){return console.error("Error saving to local audit:",r),[]}},Db=()=>{window.confirm("Are you sure you want to clear all local audit logs?")&&(localStorage.removeItem("medicationAuditLogs"),x([]),alert("Local audit logs cleared successfully"))},Ab=()=>{if(p.length===0){alert("No audit logs to export");return}try{let S=[["Timestamp","Patient ID","Patient Name","Drug Name","Instructions","Expiry Date","Requires Expiry Date","Quantity","Printed By","Basket Preserved","From Group"].join(","),...p.map(j=>[`"${new Date(j.timestamp).toLocaleString()}"`,`"${j.patientId}"`,`"${j.patientName}"`,`"${j.drugName}"`,`"${j.instructionText}"`,`"${j.expiryDate||(j.requiresExpiryDate===!1?"on item":"N/A")}"`,`"${j.requiresExpiryDate!==!1?"Yes":"No"}"`,`"${j.printQuantity}"`,`"${j.printedBy}"`,`"${j.basketPreserved?"Yes":"No"}"`,`"${j.fromGroup||""}"`].join(","))].join(`
`),E=new Blob(["\uFEFF"+S],{type:"text/csv;charset=utf-8;"}),z=document.createElement("a"),V=URL.createObjectURL(E);z.setAttribute("href",V),z.setAttribute("download",`medication_audit_logs_${new Date().toISOString().split("T")[0]}.csv`),z.style.visibility="hidden",document.body.appendChild(z),z.click(),document.body.removeChild(z),alert(`Exported ${p.length} audit logs successfully`)}catch(r){console.error("Error exporting audit logs:",r),alert("Error exporting audit logs: "+r.message)}},Tb=async()=>{let r=await Eb();try{let d=0;for(let S of r)(await rt.audit.logPrint({patientId:S.patientId,patientYear:S.patientYear,patientName:S.patientName,drugName:S.drugName,instructionText:S.instructionText,printedBy:S.printedBy,expiryDate:S.expiryDate})).success||d++;d&&console.warn(`\u26A0\uFE0F ${d} audit row(s) could not be saved to the server (kept locally)`)}catch(d){}},zb=()=>{if(!c||i.length===0||!t)return;let r=window.open("","_blank");if(!r){alert("Please allow popups for printing");return}let d=new Date().toLocaleDateString("en-GB"),S=Nb(),E="";i.forEach(z=>{let V=z.printQuantity||1;for(let j=0;j<V;j++){let it="ON ITEM";if(me(z.requiresExpiryDate)&&z.expiryDate&&z.expiryDate.includes("/")){let[Fa,$e]=z.expiryDate.split("/");it=`${Fa}/20${$e}`}else me(z.requiresExpiryDate)&&(it=z.expiryDate||"ON ITEM");E+=`
              <div class="label-container">
                <div class="label-content">
                  <div class="label-header">
                    <div class="logo-container">
                      <img src="${S}" alt="Pharmacy Logo" class="logo-image" onerror="this.style.display='none'" />
                    </div>
                    <div class="patient-info-header">
                      <div class="mrn-section">
                        M.R.N: ${c.fullId}
                      </div>
                      <div class="header-separator"></div>
                      <div class="national-id-section">
                        <span class="national-id-label">D.O.B</span>
                        <span class="national-id-number">${c.NationalID||"N/A"}</span>
                      </div>
                    </div>
                  </div>
                  <div class="patient-name">
                    <strong>${c.PatientName}</strong>
                  </div>
                  <div class="drug-name">
                    <strong>${z.DrugName}</strong>
                  </div>
                  <div class="instructions">
                    <span>${z.InstructionText}</span>
                  </div>
                  <div class="label-footer">
                    <div class="footer-line">
                      <span class="expiry-info">Exp: ${it}</span>
                      <span class="printed-by">By: ${t.fullName}</span>
                    </div>
                    <div class="footer-date">
                      <span>${d}</span>
                    </div>
                  </div>
                </div>
              </div>
            `}}),r.document.write(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>Medication Labels</title>
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <style>
              * {
                margin: 0;
                padding: 0;
                box-sizing: border-box;
              }

              body {
                margin: 0 !important;
                padding: 0 !important;
                background: white;
                font-family: "Arial Black", "Arial", sans-serif;
                display: block !important;
              }

              .label-container {
                width: 50mm !important;
                height: 30mm !important;
                border: 1px solid #000;
                padding: 0.2mm;
                margin: 0 !important;
                page-break-inside: avoid !important;
                break-inside: avoid !important;
                display: block !important;
                background: white;
              }

              .label-content {
                flex: 1;
                display: flex;
                flex-direction: column;
                height: 100%;
              }

              .label-header {
                height: 0.7cm;
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                padding-bottom: 0.2mm;
                border-bottom: 1px solid #000;
              }

              .logo-container {
                flex: 0 0 45%;
                display: flex;
                align-items: center;
                justify-content: flex-start;
                height: 100%;
              }

              .logo-image {
                max-height: 0.5cm !important;
                max-width: 100% !important;
                width: auto;
                object-fit: contain;
              }

              .patient-info-header {
                flex: 0 0 55%;
                display: flex;
                flex-direction: column;
                align-items: flex-end;
                text-align: right;
                justify-content: space-between;
                height: 100%;
                padding: 0.1mm 0;
              }

              .mrn-section {
                font-size: 5.5pt;
                font-weight: bold;
                line-height: 1.1;
                margin-bottom: 0.5mm;
              }

              .header-separator {
                width: 100%;
                height: 0.3px;
                background-color: #666;
                margin: 0.5mm 0;
              }

              .national-id-section {
                font-size: 5.5pt;
                font-weight: bold;
                line-height: 1.1;
                display: flex;
                gap: 3px;
                margin-top: 0.5mm;
              }

              .national-id-label {
                font-weight: bold;
                color: #333;
              }

              .national-id-number {
                font-weight: normal;
                color: #000;
              }

              .patient-name {
                height: 0.35cm;
                text-align: center;
                margin: 0.2mm 0;
                padding: 0.2mm 0;
                line-height: 1;
                overflow: hidden;
                border-bottom: 1px solid #000;
                font-size: 7.5pt;
                font-weight: 900;
                font-family: "Arial Black", "Arial", sans-serif;
              }

              .patient-name strong {
                display: block;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
              }

              .drug-name {
                height: 0.35cm;
                text-align: center;
                margin: 0.2mm 0;
                padding: 0.2mm 0;
                line-height: 1;
                overflow: hidden;
                border-bottom: 1px solid #000;
                font-size: 7pt;
                font-weight: 900;
                font-family: "Arial Black", "Arial", sans-serif;
              }

              .drug-name strong {
                display: block;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
              }

              .instructions {
                flex: 1;
                min-height: 0.75cm;
                margin: 0.2mm 0;
                padding: 0.4mm;
                line-height: 1.3;
                overflow: hidden;
                border-bottom: 1px solid #000;
                font-size: 7pt;
                font-weight: bold;
                font-family: "Arial", sans-serif;
              }

              .instructions span {
                display: block;
                word-wrap: break-word;
                line-height: 1.1;
                height: 100%;
                overflow: hidden;
                text-align: center;
                direction: rtl;
                font-weight: bold;
              }

              .label-footer {
                height: 0.45cm;
                font-size: 5.25pt;
                font-weight: bold;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
                padding-top: 0.2mm;
                background: white;
              }

              .footer-line {
                display: flex;
                justify-content: space-between;
                align-items: center;
                height: 0.25cm;
                padding: 0.1mm 0;
              }

              .expiry-info, .printed-by {
                font-weight: 900;
                color: #000;
                font-size: 4.50pt;
                text-transform: uppercase;
                letter-spacing: 0.1px;
              }

              .expiry-info {
                flex: 1;
                text-align: left;
              }

              .printed-by {
                flex: 1;
                text-align: right;
              }

              .footer-date {
                text-align: center;
                font-weight: 900;
                font-size: 3.50pt;
                color: #000;
                height: 0.2cm;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 0.1mm 0;
              }

              .footer-date span {
                font-weight: 900;
                text-transform: uppercase;
              }

              @media print {
                @page {
                  margin: 0 !important;
                  padding: 0 !important;
                  size: 50mm 30mm !important;
                }

                body {
                  margin: 0 !important;
                  padding: 0 !important;
                  display: block !important;
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                }

                .label-container {
                  width: 50mm !important;
                  height: 30mm !important;
                  margin: 0 !important;
                  padding: 0.2mm !important;
                  page-break-inside: avoid !important;
                  break-inside: avoid !important;
                  display: block !important;
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                }

                .label-container, .label-container * {
                  visibility: visible;
                  color: black !important;
                  background: white !important;
                }

                body * {
                  visibility: hidden;
                }

                .label-container {
                  position: relative;
                  left: 0;
                  top: 0;
                }

                .expiry-info, .printed-by, .footer-date span {
                  color: #000000 !important;
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                }
              }

              @media print and (color) {
                .label-container {
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                  filter: contrast(120%) !important;
                }

                .patient-name strong,
                .drug-name strong,
                .instructions span {
                  color: #000000 !important;
                }
              }
            </style>
          </head>
          <body>
            ${E}
            <script>
              window.onload = function() {
                setTimeout(function() {
                  window.print();
                  setTimeout(function() {
                    window.close();
                  }, 100);
                }, 100);
              }

              window.onafterprint = function() {
                window.close();
              };
            <\/script>
          </body>
          </html>
        `),r.document.close()},Rb=async()=>{if(!c){alert("Please search and select a patient first!");return}if(i.length===0){alert("Basket is empty. Please add medications first.");return}let r=i.filter(d=>me(d.requiresExpiryDate)&&!d.expiryDate);if(r.length>0){let d=r.map(S=>S.DrugName).join(", ");alert(`Please enter expiry dates for medications that require it.

Missing expiry dates for: ${d}`);return}if(!t){alert("User not logged in");return}try{zb(),await Tb(),alert(`Labels printed successfully for patient: ${c.PatientName}! Basket items preserved for next patient.`)}catch(d){console.error("Print error:",d),alert("Print completed, but there was an issue with audit logging. Check console for details.")}};return t?(0,o.jsxs)("div",{className:"App",children:[(0,o.jsxs)("header",{className:"app-header",children:[(0,o.jsx)("h1",{children:"\u{1F48A} Medication Label Printing System"}),(0,o.jsxs)("div",{className:"user-info",children:[(0,o.jsxs)("span",{children:["Welcome, ",(0,o.jsx)("strong",{children:t.fullName||"User"}),Ta&&(0,o.jsxs)("span",{style:{color:"#ff6b6b",marginLeft:"10px"},children:["\u{1F451} ",t.role==="admin"?"ADMIN":"MANAGER"]})]}),Ta&&(0,o.jsx)("button",{onClick:xs,className:"admin-panel-btn",children:"\u{1F451} Admin Panel"})]})]}),(0,o.jsxs)("div",{className:"tab-navigation",children:[(0,o.jsx)("button",{className:`tab-button ${R==="medications"?"active":""}`,onClick:()=>H("medications"),children:"\u{1F48A} Medications & Printing"}),(0,o.jsxs)("button",{className:`tab-button ${R==="auditLogs"?"active":""}`,onClick:()=>{H("auditLogs"),ri()},children:["\u{1F4CA} Audit Logs (",p.length,")"]})]}),R==="medications"?(0,o.jsxs)("div",{className:"main-container",children:[(0,o.jsxs)("div",{className:"left-panel",children:[(0,o.jsxs)("div",{className:"section patient-search",children:[(0,o.jsx)("h2",{children:"\u{1F50D} Patient Search"}),(0,o.jsx)("form",{onSubmit:gb,className:"search-form",children:(0,o.jsxs)("div",{className:"input-group",children:[(0,o.jsx)("input",{type:"text",name:"patientId",placeholder:"Patient ID",required:!0}),(0,o.jsx)("input",{type:"text",name:"year",placeholder:"Year",defaultValue:"2025",required:!0}),(0,o.jsx)("button",{type:"submit",children:"Search Patient"})]})}),c&&(0,o.jsxs)("div",{className:"patient-info",children:[(0,o.jsxs)("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:"10px"},children:[(0,o.jsx)("h3",{style:{margin:0},children:"\u2705 Patient Found"}),(0,o.jsx)("button",{onClick:ib,style:{padding:"5px 10px",backgroundColor:"#ffc107",color:"#000",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"12px",fontWeight:"bold"},title:"Clear patient but keep basket items",children:"\u{1F504} Change Patient"})]}),(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"Name:"})," ",c.PatientName]}),(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"ID:"})," ",c.fullId]}),(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"Date of Birth:"})," ",c.NationalID||"N/A"]}),(0,o.jsxs)("div",{style:{marginTop:"10px",padding:"8px",backgroundColor:"#e8f4fd",borderRadius:"5px",fontSize:"12px"},children:[(0,o.jsx)("strong",{children:"\u{1F4A1} Tip:"})," Basket items (",i.length,") are preserved after printing. Change patient above to print labels for another patient with the same items."]})]})]}),(0,o.jsxs)("div",{className:"section medications-section",children:[(0,o.jsx)("h2",{children:"\u{1F48A} Available Medications & Protocols"}),(0,o.jsxs)("div",{className:"view-mode-tabs",style:{marginBottom:"15px"},children:[(0,o.jsxs)("button",{className:`view-mode-tab ${T==="drugs"?"active":""}`,onClick:()=>C("drugs"),children:["\u{1F48A} Medications (",l.length,")"]}),(0,o.jsxs)("button",{className:`view-mode-tab ${T==="protocols"?"active":""}`,onClick:()=>C("protocols"),children:["\u{1F4CB} Protocols (",Xt.length,")"]})]}),(0,o.jsxs)("div",{className:"custom-drug-buttons",style:{margin:"10px 0",display:"flex",gap:"10px",flexWrap:"wrap"},children:[Hp&&(0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)("button",{onClick:vs,className:"add-drug-button",style:{padding:"8px 15px",backgroundColor:"#28a745",color:"white",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},children:"\u{1F48A} Add New Drug to Database"}),(0,o.jsx)("button",{onClick:pb,className:"quick-add-button",style:{padding:"8px 15px",backgroundColor:"#17a2b8",color:"white",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},children:"\u2795 Quick Add Custom Drug"})]}),Gp&&(0,o.jsx)("button",{onClick:si,className:"group-management-button",style:{padding:"8px 15px",backgroundColor:"#4a6fa5",color:"white",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},children:"\u{1F4CB} Manage Medication Protocols"}),wp&&(0,o.jsx)("button",{onClick:ys,className:"patient-management-button",style:{padding:"8px 15px",backgroundColor:"#6f42c1",color:"white",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},children:"\u{1F465} Manage Patients"}),Yp&&(0,o.jsx)("button",{onClick:xs,className:"admin-panel-main-btn",style:{padding:"8px 15px",backgroundColor:"#dc3545",color:"white",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},children:"\u{1F451} Admin Panel"})]}),T==="drugs"&&(0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)("input",{type:"text",placeholder:"Search by medication name or active ingredient...",value:m,onChange:r=>h(r.target.value),className:"search-input",style:{textAlign:"right",marginBottom:"10px"}}),m&&(0,o.jsxs)("div",{style:{margin:"5px 0",fontSize:"0.9em",color:"#666"},children:[uo.length,' medications found for "',m,'"']}),(0,o.jsxs)("div",{className:"custom-instruction-toggle",children:[(0,o.jsxs)("label",{children:[(0,o.jsx)("input",{type:"checkbox",checked:g,onChange:r=>f(r.target.checked)}),"Use Custom Instruction"]}),g&&(0,o.jsx)("textarea",{placeholder:"Enter custom instruction...",value:_,onChange:r=>L(r.target.value),rows:"3"})]}),(0,o.jsx)("div",{className:"medications-list",children:uo.length===0&&m?(0,o.jsxs)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:['No medications found for "',m,'"']}):uo.map((r,d)=>(0,o.jsx)(vp,{medication:r,patients:c,addToBasket:bs,doesNotRequireExpiry:oi,isGroup:!1,onAddGroup:oo},Oh(r,d)))})]}),T==="protocols"&&(0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)("input",{type:"text",placeholder:"Search protocols by name or description...",value:v,onChange:r=>b(r.target.value),className:"search-input",style:{textAlign:"right",marginBottom:"10px"}}),v&&(0,o.jsxs)("div",{style:{margin:"5px 0",fontSize:"0.9em",color:"#666"},children:[ci.length,' protocols found for "',v,'"']}),(0,o.jsx)("div",{className:"medications-list",children:ci.length===0&&v?(0,o.jsxs)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:['No protocols found for "',v,'"']}):ci.length===0?(0,o.jsx)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:"No medication protocols available yet. Create your first protocol!"}):ci.map(r=>(0,o.jsx)(vp,{medication:{...r,DrugName:r.groupName,Instruction:r.description||`Medication protocol with ${r.drugCount||0} drugs`,isGroup:!0},patients:c,addToBasket:bs,doesNotRequireExpiry:oi,isGroup:!0,onAddGroup:oo},`group-${r.groupId}`))})]})]})]}),(0,o.jsxs)("div",{className:"right-panel",children:[(0,o.jsxs)("div",{className:"section basket-section",children:[(0,o.jsxs)("h2",{children:["\u{1F6D2} Medication Basket (",i.length," items)"]}),i.length===0?(0,o.jsx)("p",{className:"empty-basket",children:"Basket is empty"}):(0,o.jsx)("div",{className:"basket-list",children:i.map(r=>(0,o.jsx)(qh,{item:r,updateMedicationQuantity:Wp,handleExpiryMonthChange:Fp,handleExpiryYearChange:Ip,removeFromBasket:tb,requiresExpiry:me,months:qp,years:Bp},r.TempID))}),i.length>0&&(0,o.jsxs)("div",{className:"basket-controls",style:{display:"flex",gap:"10px",flexWrap:"wrap"},children:[(0,o.jsx)("button",{onClick:eb,className:"clear-btn",children:"\u{1F5D1}\uFE0F Clear Entire Basket"}),(0,o.jsx)("button",{onClick:ab,style:{padding:"8px 12px",backgroundColor:"#17a2b8",color:"white",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},title:"Create a copy of current basket",children:"\u{1F4CB} Copy Basket"}),(0,o.jsx)("button",{onClick:lb,style:{padding:"8px 12px",backgroundColor:"#ffc107",color:"#000",border:"none",borderRadius:"5px",cursor:"pointer",fontSize:"14px"},title:"Reset all expiry dates",children:"\u{1F504} Reset Expiry Dates"})]})]}),c&&i.length>0&&(0,o.jsxs)("div",{className:"section print-section",children:[(0,o.jsx)("h2",{children:"\u{1F5A8}\uFE0F Print Labels"}),(0,o.jsxs)("div",{style:{marginBottom:"15px",padding:"10px",backgroundColor:"#e8f5e8",borderRadius:"5px",border:"1px solid #28a745"},children:[(0,o.jsx)("strong",{children:"\u26A0\uFE0F Basket Preservation Mode:"}),(0,o.jsxs)("p",{style:{margin:"5px 0 0 0",fontSize:"13px"},children:["After printing, basket items will ",(0,o.jsx)("strong",{children:"NOT"})," be cleared. You can change patients and print again with the same items."]})]}),(0,o.jsxs)("div",{className:"print-controls",children:[(0,o.jsx)("button",{onClick:Rb,className:"print-btn",children:"\u{1F5A8}\uFE0F Print All Labels"}),(0,o.jsxs)("div",{className:"print-summary",children:[(0,o.jsx)("p",{children:(0,o.jsx)("strong",{children:"Print Summary:"})}),(0,o.jsxs)("p",{children:["Patient: ",c.PatientName]}),(0,o.jsxs)("p",{children:["Total Labels: ",Qp]}),(0,o.jsxs)("p",{children:["Medications: ",i.length]}),(0,o.jsxs)("p",{style:{color:Lp.length>0?"red":"green"},children:["Expiry Dates:"," ",fs.filter(r=>r.expiryDate).length,"/",fs.length," set"]})]})]})]})]})]}):(0,o.jsx)("div",{className:"audit-logs-container",children:(0,o.jsxs)("div",{className:"section",children:[(0,o.jsx)("h2",{children:"\u{1F4CA} Medication Printing Audit Logs"}),(0,o.jsxs)("div",{className:"audit-controls",children:[(0,o.jsx)("button",{onClick:ri,className:"refresh-btn",children:"\u{1F504} Refresh Logs"}),(0,o.jsxs)("button",{onClick:Ab,className:"export-btn",disabled:p.length===0,children:["\u{1F4C8} Export to Excel (",p.length," records)"]}),(0,o.jsx)("button",{onClick:Db,className:"clear-logs-btn",children:"\u{1F5D1}\uFE0F Clear All Logs"})]}),p.length===0?(0,o.jsx)("div",{className:"no-logs-message",children:(0,o.jsx)("p",{children:"No audit logs found. Printed labels will appear here."})}):(0,o.jsxs)("div",{className:"audit-logs-list",children:[(0,o.jsxs)("div",{className:"logs-summary",children:[(0,o.jsxs)("p",{children:["Total Records: ",(0,o.jsx)("strong",{children:p.length})]}),(0,o.jsxs)("p",{children:["Last Updated: ",(0,o.jsx)("strong",{children:new Date().toLocaleString()})]})]}),(0,o.jsx)("div",{className:"logs-table-container",children:(0,o.jsxs)("table",{className:"audit-logs-table",children:[(0,o.jsx)("thead",{children:(0,o.jsxs)("tr",{children:[(0,o.jsx)("th",{children:"Timestamp"}),(0,o.jsx)("th",{children:"Patient Name"}),(0,o.jsx)("th",{children:"Patient ID"}),(0,o.jsx)("th",{children:"Drug Name"}),(0,o.jsx)("th",{children:"Instructions"}),(0,o.jsx)("th",{children:"Expiry Date"}),(0,o.jsx)("th",{children:"Requires Expiry"}),(0,o.jsx)("th",{children:"Quantity"}),(0,o.jsx)("th",{children:"Printed By"}),(0,o.jsx)("th",{children:"Basket Preserved"}),(0,o.jsx)("th",{children:"From Group"})]})}),(0,o.jsx)("tbody",{children:p.slice().reverse().map((r,d)=>(0,o.jsxs)("tr",{className:d%2===0?"even":"odd",children:[(0,o.jsx)("td",{children:new Date(r.timestamp).toLocaleString()}),(0,o.jsx)("td",{children:r.patientName}),(0,o.jsx)("td",{children:r.patientId}),(0,o.jsx)("td",{children:r.drugName}),(0,o.jsx)("td",{children:r.instructionText}),(0,o.jsx)("td",{children:r.expiryDate||(r.requiresExpiryDate===!1?"Specified On Container":"N/A")}),(0,o.jsx)("td",{children:r.requiresExpiryDate!==!1?"Yes":"No"}),(0,o.jsx)("td",{children:r.printQuantity}),(0,o.jsx)("td",{children:r.printedBy}),(0,o.jsx)("td",{children:r.basketPreserved?"Yes":"No"}),(0,o.jsx)("td",{children:r.fromGroup||"-"})]},`${r.id}-${d}`))})]})})]})]})}),q&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:Ju?"\u2795 Quick Add Custom Drug":"\u{1F48A} Add New Drug to Database"}),(0,o.jsx)("button",{className:"close-button",onClick:gi,children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Drug Name *"}),(0,o.jsx)("input",{type:"text",value:Z.drugName,onChange:r=>Pl("drugName",r.target.value),placeholder:"Enter drug name...",required:!0})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Instructions"}),(0,o.jsx)("textarea",{value:Z.instructionText,onChange:r=>Pl("instructionText",r.target.value),placeholder:"Enter usage instructions...",rows:"3"})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Active Ingredient (\u0627\u0644\u0645\u0627\u062F\u0629 \u0627\u0644\u0641\u0639\u0627\u0644\u0629)"}),(0,o.jsx)("input",{type:"text",value:Z.activeIngredient,onChange:r=>Pl("activeIngredient",r.target.value),placeholder:"Enter active ingredient..."})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"International Code (Barcode)"}),(0,o.jsx)("input",{type:"text",value:Z.internationalCode,onChange:r=>Pl("internationalCode",r.target.value),placeholder:"Enter barcode number..."})]}),(0,o.jsxs)("div",{className:"form-group",style:{marginTop:"15px",padding:"10px",backgroundColor:"#f8f9fa",borderRadius:"5px",border:"1px solid #dee2e6"},children:[(0,o.jsxs)("label",{style:{display:"flex",alignItems:"center",cursor:"pointer"},children:[(0,o.jsx)("input",{type:"checkbox",checked:Z.requiresExpiryDate,onChange:r=>{Pl("requiresExpiryDate",r.target.checked)},style:{marginRight:"10px",width:"18px",height:"18px"}}),(0,o.jsx)("strong",{style:{fontSize:"14px",color:"#333"},children:"\u2611\uFE0F Requires Expiry Date on Label"})]}),(0,o.jsx)("small",{style:{display:"block",marginTop:"5px",color:"#6c757d",marginLeft:"28px"},children:Z.requiresExpiryDate?"\u2713 This drug WILL require an expiry date when added to basket":'\u2717 This drug will NOT require an expiry date (will show "On The Item")'})]}),(0,o.jsxs)("div",{className:"modal-actions",children:[(0,o.jsx)("button",{className:"secondary-button",onClick:gi,children:"Cancel"}),Ju?(0,o.jsx)("button",{className:"primary-button",onClick:yb,disabled:!Z.drugName.trim(),children:"\u2795 Add to Basket Only"}):(0,o.jsx)("button",{className:"primary-button save-custom-drug-btn",onClick:bb,disabled:!Z.drugName.trim(),children:"\u{1F4BE} Save to Database & Add to Basket"})]}),(0,o.jsx)("div",{className:"modal-info",children:(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"Note:"}),Ju?" This will add the drug to your basket only (not saved to database).":" This will save the drug to the database and add it to your basket."]})})]})]})}),Up&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content extra-large-modal",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:"\u{1F4CB} Medication Protocols Management"}),(0,o.jsx)("button",{className:"close-button",onClick:jp,children:"\u2715"})]}),(0,o.jsx)("div",{className:"modal-body",children:Ta?(0,o.jsxs)(o.Fragment,{children:[(0,o.jsxs)("div",{className:"group-management-controls",children:[(0,o.jsx)("div",{className:"search-container",children:(0,o.jsxs)("form",{onSubmit:r=>{r.preventDefault()},className:"search-form",children:[(0,o.jsx)("input",{type:"text",placeholder:"Search protocols...",value:ii,onChange:r=>lo(r.target.value),className:"search-input"}),(0,o.jsx)("button",{type:"button",onClick:()=>lo(""),className:"clear-search",children:"Clear"})]})}),(0,o.jsx)("button",{onClick:gs,className:"add-group-btn",children:"\u2795 Create New Protocol"})]}),(0,o.jsxs)("div",{className:"groups-list-container",children:[(0,o.jsxs)("div",{className:"list-header",children:[(0,o.jsxs)("h3",{children:["Available Protocols (",Xt.length," total)"]}),(0,o.jsx)("div",{className:"protocols-info",children:"Protocols allow quick addition of multiple medications at once"})]}),Xt.length===0?(0,o.jsx)("div",{className:"no-groups-message",children:(0,o.jsx)("p",{children:"No medication protocols found. Create your first protocol to save time!"})}):(0,o.jsx)(o.Fragment,{children:(0,o.jsx)("div",{className:"groups-table-container",children:(0,o.jsxs)("table",{className:"groups-table",children:[(0,o.jsx)("thead",{children:(0,o.jsxs)("tr",{children:[(0,o.jsx)("th",{children:"Protocol Name"}),(0,o.jsx)("th",{children:"Description"}),(0,o.jsx)("th",{children:"Medications"}),(0,o.jsx)("th",{children:"Created By"}),(0,o.jsx)("th",{children:"Actions"})]})}),(0,o.jsx)("tbody",{children:Xt.filter(r=>!ii||r.groupName.toLowerCase().includes(ii.toLowerCase())||r.description&&r.description.toLowerCase().includes(ii.toLowerCase())).map((r,d)=>{var S;return(0,o.jsxs)("tr",{className:d%2===0?"even":"odd",children:[(0,o.jsx)("td",{className:"group-name-cell",children:(0,o.jsx)("strong",{children:r.groupName})}),(0,o.jsx)("td",{children:r.description||"No description"}),(0,o.jsx)("td",{children:(0,o.jsxs)("span",{style:{backgroundColor:"#4a6fa5",color:"white",padding:"2px 8px",borderRadius:"10px",fontSize:"12px",fontWeight:"bold"},children:[r.drugCount||((S=r.drugs)==null?void 0:S.length)||0," medications"]})}),(0,o.jsx)("td",{children:r.createdBy||"Admin"}),(0,o.jsxs)("td",{className:"group-actions",children:[(0,o.jsx)("button",{onClick:()=>Pp(r),className:"view-group-btn",title:"View protocol details",children:"\u{1F441}\uFE0F View"}),(0,o.jsx)("button",{onClick:()=>$p(r),className:"edit-group-btn",title:"Edit protocol",children:"\u270F\uFE0F Edit"}),(0,o.jsx)("button",{onClick:()=>Jp(r),className:"delete-group-btn",title:"Delete protocol",children:"\u{1F5D1}\uFE0F Delete"})]})]},`${r.groupId}-${d}`)})})]})})})]})]}):(0,o.jsxs)("div",{style:{textAlign:"center",padding:"40px"},children:[(0,o.jsx)("h3",{children:"\u26D4 Access Denied"}),(0,o.jsx)("p",{children:"Only system administrators can manage medication protocols."}),(0,o.jsx)("p",{children:"Please contact your administrator to create or modify medication groups."})]})})]})}),Op&&Ta&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content extra-large-modal",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:F?"\u270F\uFE0F Edit Medication Protocol":"\u2795 Create New Medication Protocol"}),(0,o.jsx)("button",{className:"close-button",onClick:di,children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[(0,o.jsxs)("div",{style:{display:"flex",gap:"20px",height:"500px"},children:[(0,o.jsxs)("div",{style:{flex:1,display:"flex",flexDirection:"column"},children:[(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Protocol Name *"}),(0,o.jsx)("input",{type:"text",value:F?F.groupName:Bt.groupName,onChange:r=>ps("groupName",r.target.value),placeholder:"e.g., Hormonal Treatment 1, Post-Op Protocol",required:!0})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Description"}),(0,o.jsx)("textarea",{value:F?F.description:Bt.description,onChange:r=>ps("description",r.target.value),placeholder:"Brief description of this protocol (optional)",rows:"3"})]}),(0,o.jsxs)("div",{style:{flex:1,marginTop:"15px"},children:[(0,o.jsxs)("h4",{children:["Medications in this Protocol (",F?F.drugs.length:Bt.drugs.length,")"]}),(F?F.drugs:Bt.drugs).length===0?(0,o.jsx)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:"No medications added yet. Select medications from the right panel."}):(0,o.jsx)("div",{style:{border:"1px solid #dee2e6",borderRadius:"5px",padding:"10px",maxHeight:"300px",overflowY:"auto"},children:(F?F.drugs:Bt.drugs).map((r,d)=>{let S=r.uniqueId||`${r.DrugID||r.id}-${r.DrugName||""}-${r.Instruction||""}`;return(0,o.jsxs)("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px",backgroundColor:d%2===0?"#f8f9fa":"white",borderBottom:"1px solid #eee"},children:[(0,o.jsxs)("div",{style:{flex:1},children:[(0,o.jsx)("strong",{children:r.DrugName}),r.Instruction&&(0,o.jsx)("div",{style:{fontSize:"12px",color:"#666",marginTop:"2px"},children:(0,o.jsx)("em",{children:r.Instruction})}),(0,o.jsxs)("div",{style:{fontSize:"12px",color:"#666",marginTop:"5px"},children:["Default quantity:",(0,o.jsx)("input",{type:"number",min:"1",max:"10",value:r.defaultQuantity||1,onChange:E=>Zp(S,E.target.value),style:{width:"50px",marginLeft:"10px",padding:"3px",fontSize:"12px"}}),(0,o.jsx)("span",{style:{marginLeft:"10px",fontSize:"11px",color:r.requires_expiry_date!==!1?"#28a745":"#dc3545"},children:r.requires_expiry_date!==!1?"\u2713 Requires expiry date":"\u2717 No expiry date required"})]})]}),(0,o.jsx)("button",{onClick:()=>Xp(S),style:{backgroundColor:"#dc3545",color:"white",border:"none",borderRadius:"3px",padding:"3px 8px",cursor:"pointer",fontSize:"12px"},children:"Remove"})]},`${S}-${d}`)})})]})]}),(0,o.jsxs)("div",{style:{flex:1,borderLeft:"1px solid #dee2e6",paddingLeft:"20px"},children:[(0,o.jsxs)("h4",{children:["Available Medications (",ni.length,")"]}),(0,o.jsx)("div",{style:{marginBottom:"10px"},children:(0,o.jsx)("input",{type:"text",placeholder:"Search medications by name, instruction, or active ingredient...",value:ds,onChange:r=>ui(r.target.value),style:{width:"100%",padding:"8px"}})}),(0,o.jsx)("div",{style:{border:"1px solid #dee2e6",borderRadius:"5px",padding:"10px",height:"350px",overflowY:"auto"},children:ni.length===0?(0,o.jsx)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:"Loading medications..."}):(0,o.jsx)(o.Fragment,{children:(()=>{let r=ni.filter(d=>{if(!io)return!0;let S=io.toLowerCase();return d.DrugName&&d.DrugName.toLowerCase().includes(S)||d.Instruction&&d.Instruction.toLowerCase().includes(S)||d.active_ingredient&&d.active_ingredient.toLowerCase().includes(S)});return r.length===0?(0,o.jsxs)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:['No medications found for "',io,'"']}):r.map((d,S)=>{let z=(F?F.drugs:Bt.drugs).some(j=>`${j.DrugID||j.id}-${j.DrugName||""}-${j.Instruction||""}`==`${d.DrugID||d.id}-${d.DrugName||""}-${d.Instruction||""}`),V=d.requires_expiry_date!==!1?"\u2713 Requires expiry":"\u2717 No expiry";return(0,o.jsxs)("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px",backgroundColor:S%2===0?"#f8f9fa":"white",borderBottom:"1px solid #eee",opacity:z?.6:1,borderRadius:"5px",marginBottom:"5px"},children:[(0,o.jsxs)("div",{style:{flex:1},children:[(0,o.jsxs)("div",{style:{display:"flex",alignItems:"center",gap:"8px"},children:[(0,o.jsx)("strong",{style:{fontSize:"14px"},children:d.DrugName}),(0,o.jsx)("span",{style:{fontSize:"11px",color:d.requires_expiry_date!==!1?"#28a745":"#dc3545",backgroundColor:d.requires_expiry_date!==!1?"#e8f5e8":"#ffe6e6",padding:"2px 6px",borderRadius:"10px"},children:V})]}),d.Instruction&&(0,o.jsx)("div",{style:{fontSize:"12px",color:"#555",marginTop:"4px",fontStyle:"italic"},children:d.Instruction}),d.active_ingredient&&(0,o.jsxs)("div",{style:{fontSize:"11px",color:"#666",marginTop:"2px"},children:[(0,o.jsx)("strong",{children:"Active:"})," ",d.active_ingredient]})]}),z?(0,o.jsx)("span",{style:{color:"#28a745",fontSize:"12px",fontWeight:"bold",backgroundColor:"#e8f5e8",padding:"4px 8px",borderRadius:"5px"},children:"\u2713 Added"}):(0,o.jsx)("button",{onClick:()=>kp(d),style:{backgroundColor:"#28a745",color:"white",border:"none",borderRadius:"5px",padding:"6px 12px",cursor:"pointer",fontSize:"12px",fontWeight:"bold"},title:`Add ${d.DrugName} - ${d.Instruction||"No specific instructions"}`,children:"Add"})]},`${d.DrugID||d.id}-${S}`)})})()})}),(0,o.jsxs)("div",{style:{marginTop:"10px",fontSize:"11px",color:"#666",textAlign:"center"},children:[(0,o.jsxs)("p",{children:["Each medication shown is unique based on:",(0,o.jsx)("br",{}),(0,o.jsx)("strong",{children:"Drug Name + Instruction + Expiry Requirement"})]}),(0,o.jsx)("p",{children:"Duplicates have been automatically removed."})]})]})]}),(0,o.jsxs)("div",{className:"modal-actions",style:{marginTop:"20px"},children:[(0,o.jsx)("button",{className:"secondary-button",onClick:di,children:"Cancel"}),F?(0,o.jsx)("button",{className:"primary-button",onClick:Kp,disabled:!F.groupName||F.drugs.length===0,children:"\u{1F4BE} Update Protocol"}):(0,o.jsx)("button",{className:"primary-button",onClick:Vp,disabled:!Bt.groupName||Bt.drugs.length===0,children:"\u{1F4BE} Create Protocol"})]})]})]})}),rs&&Te&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content large-modal",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsxs)("h2",{children:["\u{1F4CB} Protocol Details: ",Te.groupName]}),(0,o.jsx)("button",{className:"close-button",onClick:()=>Kl(!1),children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[Te.description&&(0,o.jsxs)("div",{style:{marginBottom:"15px",padding:"10px",backgroundColor:"#f8f9fa",borderRadius:"5px"},children:[(0,o.jsx)("strong",{children:"Description:"})," ",Te.description]}),(0,o.jsxs)("h4",{children:["Medications in this Protocol (",((Ss=Te.drugs)==null?void 0:Ss.length)||0,")"]}),!Te.drugs||Te.drugs.length===0?(0,o.jsx)("div",{style:{textAlign:"center",padding:"20px",color:"#666"},children:"No medications in this protocol"}):(0,o.jsx)("div",{style:{border:"1px solid #dee2e6",borderRadius:"5px",padding:"10px",maxHeight:"300px",overflowY:"auto"},children:Te.drugs.map((r,d)=>(0,o.jsx)("div",{style:{padding:"10px",backgroundColor:d%2===0?"#f8f9fa":"white",borderBottom:"1px solid #eee",marginBottom:"5px"},children:(0,o.jsx)("div",{style:{display:"flex",justifyContent:"space-between"},children:(0,o.jsxs)("div",{style:{flex:1},children:[(0,o.jsx)("strong",{style:{fontSize:"14px"},children:r.DrugName}),r.Instruction&&(0,o.jsxs)("div",{style:{fontSize:"12px",color:"#666",marginTop:"3px"},children:[(0,o.jsx)("strong",{children:"Instructions:"})," ",r.Instruction]}),(0,o.jsxs)("div",{style:{fontSize:"12px",color:"#666",marginTop:"5px"},children:[(0,o.jsxs)("div",{children:["Default Quantity: ",(0,o.jsxs)("strong",{children:[r.defaultQuantity||1," labels"]})]}),r.active_ingredient&&(0,o.jsxs)("div",{children:["Active Ingredient: ",r.active_ingredient]}),(0,o.jsxs)("div",{children:["Requires Expiry Date: ",r.requires_expiry_date!==!1?"Yes":"No"]})]})]})})},`${r.DrugID}-${d}`))}),(0,o.jsxs)("div",{className:"modal-actions",style:{marginTop:"20px"},children:[(0,o.jsx)("button",{className:"secondary-button",onClick:()=>Kl(!1),children:"Close"}),(0,o.jsx)("button",{className:"primary-button",onClick:()=>oo(Te),disabled:!c,children:"\u2795 Add Protocol to Basket"})]})]})]})}),Ap&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content large-modal",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:"\u{1F465} Patient Management"}),(0,o.jsx)("button",{className:"close-button",onClick:hs,children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[(0,o.jsxs)("div",{className:"patient-management-controls",children:[(0,o.jsx)("div",{className:"search-container",children:(0,o.jsxs)("form",{onSubmit:fb,className:"search-form",children:[(0,o.jsx)("input",{type:"text",placeholder:"Search by name, ID, or date of birth...",value:$a,onChange:r=>$u(r.target.value),className:"search-input"}),(0,o.jsx)("button",{type:"submit",children:"\u{1F50D} Search"}),$a&&(0,o.jsx)("button",{type:"button",onClick:mb,className:"clear-search",children:"Clear"})]})}),(0,o.jsx)("button",{onClick:ub,className:"add-patient-btn",children:"\u2795 Add New Patient"})]}),(0,o.jsxs)("div",{className:"patients-list-container",children:[(0,o.jsxs)("div",{className:"list-header",children:[(0,o.jsxs)("h3",{children:["Patients List (",fe.total," total)"]}),(0,o.jsxs)("div",{className:"pagination-info",children:["Page ",fe.page," of ",fe.totalPages]})]}),ts.length===0?(0,o.jsx)("div",{className:"no-patients-message",children:(0,o.jsxs)("p",{children:["No patients found. ",$a?"Try a different search.":"Add your first patient!"]})}):(0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)("div",{className:"patients-table-container",children:(0,o.jsxs)("table",{className:"patients-table",children:[(0,o.jsx)("thead",{children:(0,o.jsxs)("tr",{children:[(0,o.jsx)("th",{children:"Patient ID"}),(0,o.jsx)("th",{children:"Year"}),(0,o.jsx)("th",{children:"Patient Name"}),(0,o.jsx)("th",{children:"Date of Birth"}),(0,o.jsx)("th",{children:"Actions"})]})}),(0,o.jsx)("tbody",{children:ts.map((r,d)=>(0,o.jsxs)("tr",{className:d%2===0?"even":"odd",children:[(0,o.jsx)("td",{children:r.PatientID}),(0,o.jsx)("td",{children:r.Year}),(0,o.jsx)("td",{className:"patient-name-cell",children:r.PatientName}),(0,o.jsx)("td",{children:r.NationalID||"N/A"}),(0,o.jsxs)("td",{className:"actions-cell",children:[(0,o.jsx)("button",{onClick:()=>db(r),className:"select-btn",title:"Select this patient",children:"\u2705 Select"}),(0,o.jsx)("button",{onClick:()=>cb(r),className:"edit-btn",title:"Edit patient",children:"\u270F\uFE0F Edit"}),(0,o.jsx)("button",{onClick:()=>sb(r),className:"delete-btn",title:"Delete patient",children:"\u{1F5D1}\uFE0F Delete"})]})]},`${r.PatientID}-${r.Year}-${d}`))})]})}),fe.totalPages>1&&(0,o.jsxs)("div",{className:"pagination-controls",children:[(0,o.jsx)("button",{onClick:()=>Pe(fe.page-1,$a),disabled:fe.page<=1,className:"pagination-btn",children:"\u25C0 Previous"}),(0,o.jsxs)("span",{className:"page-info",children:["Page ",fe.page," of ",fe.totalPages]}),(0,o.jsx)("button",{onClick:()=>Pe(fe.page+1,$a),disabled:fe.page>=fe.totalPages,className:"pagination-btn",children:"Next \u25B6"})]})]})]}),c&&(0,o.jsxs)("div",{className:"current-patient-info",children:[(0,o.jsx)("h4",{children:"\u2705 Currently Selected Patient:"}),(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"Name:"})," ",c.PatientName]}),(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"ID:"})," ",c.fullId]}),c.NationalID&&(0,o.jsxs)("p",{children:[(0,o.jsx)("strong",{children:"Date of Birth:"})," ",c.NationalID]})]})]})]})}),Tp&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:ct?"\u270F\uFE0F Edit Patient":"\u2795 Add New Patient"}),(0,o.jsx)("button",{className:"close-button",onClick:fi,children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Patient ID *"}),(0,o.jsx)("input",{type:"text",value:ct?ct.PatientID:gt.patientId,onChange:r=>mi("patientId",r.target.value),placeholder:"Enter patient ID",required:!0,disabled:!!ct})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Year *"}),(0,o.jsx)("input",{type:"text",value:ct?ct.Year:gt.year,onChange:r=>mi("year",r.target.value),placeholder:"Enter year (e.g., 2025)",required:!0,disabled:!!ct}),(0,o.jsx)("small",{children:"Two-digit year format (e.g., 2025 for 2025)"})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Patient Name *"}),(0,o.jsx)("input",{type:"text",value:ct?ct.PatientName:gt.patientName,onChange:r=>mi("patientName",r.target.value),placeholder:"Enter patient full name",required:!0})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Date of Birth"}),(0,o.jsx)("input",{type:"text",value:ct?ct.dateOfBirth:gt.dateOfBirth,onChange:r=>mi("dateOfBirth",r.target.value),placeholder:"Enter date of birth (optional)"}),(0,o.jsx)("small",{children:"Will be stored as Date of Birth in the database"})]}),(0,o.jsxs)("div",{className:"modal-actions",children:[(0,o.jsx)("button",{className:"secondary-button",onClick:fi,children:"Cancel"}),ct?(0,o.jsx)("button",{className:"primary-button",onClick:rb,disabled:!ct.PatientName,children:"\u{1F4BE} Update Patient"}):(0,o.jsx)("button",{className:"primary-button",onClick:ob,disabled:!gt.patientId||!gt.year||!gt.patientName,children:"\u{1F4BE} Add Patient"})]})]})]})}),_p&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content extra-large-modal",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:"\u{1F451} System Administration Panel"}),(0,o.jsx)("button",{className:"close-button",onClick:hb,children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[(0,o.jsxs)("div",{className:"admin-tabs",children:[(0,o.jsx)("button",{className:`admin-tab ${ye==="dashboard"?"active":""}`,onClick:()=>Wa("dashboard"),children:"\u{1F4CA} Dashboard"}),(0,o.jsx)("button",{className:`admin-tab ${ye==="users"?"active":""}`,onClick:()=>Wa("users"),children:"\u{1F465} User Management"}),(0,o.jsx)("button",{className:`admin-tab ${ye==="statistics"?"active":""}`,onClick:()=>Wa("statistics"),children:"\u{1F4C8} Statistics"}),(0,o.jsx)("button",{className:`admin-tab ${ye==="activity"?"active":""}`,onClick:()=>Wa("activity"),children:"\u{1F504} Recent Activity"}),(0,o.jsx)("button",{className:`admin-tab ${ye==="protocols"?"active":""}`,onClick:()=>Wa("protocols"),children:"\u{1F4CB} Medication Protocols"})]}),ye==="dashboard"&&(0,o.jsxs)("div",{className:"admin-dashboard",children:[(0,o.jsx)("h3",{children:"System Overview"}),(0,o.jsxs)("div",{className:"dashboard-cards",children:[(0,o.jsxs)("div",{className:"dashboard-card",children:[(0,o.jsx)("h4",{children:"\u{1F48A} Medications"}),(0,o.jsx)("p",{className:"card-number",children:qt.totalMedications||0}),(0,o.jsx)("p",{children:"Total drugs in database"})]}),(0,o.jsxs)("div",{className:"dashboard-card",children:[(0,o.jsx)("h4",{children:"\u{1F465} Patients"}),(0,o.jsx)("p",{className:"card-number",children:qt.totalPatients||0}),(0,o.jsx)("p",{children:"Registered patients"})]}),(0,o.jsxs)("div",{className:"dashboard-card",children:[(0,o.jsx)("h4",{children:"\u{1F4CB} Audit Logs"}),(0,o.jsx)("p",{className:"card-number",children:qt.auditLogsCount||0}),(0,o.jsx)("p",{children:"Printed labels"})]}),(0,o.jsxs)("div",{className:"dashboard-card",children:[(0,o.jsx)("h4",{children:"\u{1F4CA} Protocols"}),(0,o.jsx)("p",{className:"card-number",children:qt.totalMedicationGroups||0}),(0,o.jsx)("p",{children:"Medication protocols"})]})]}),(0,o.jsxs)("div",{className:"quick-actions",children:[(0,o.jsx)("h4",{children:"Quick Actions"}),(0,o.jsxs)("div",{className:"action-buttons",children:[(0,o.jsx)("button",{onClick:ys,className:"action-btn",children:"\u{1F465} Manage Patients"}),(0,o.jsx)("button",{onClick:vs,className:"action-btn",children:"\u{1F48A} Add New Drug"}),(0,o.jsx)("button",{onClick:si,className:"action-btn",children:"\u{1F4CB} Manage Protocols"}),(0,o.jsx)("button",{onClick:ro,className:"action-btn",children:"\u{1F504} Refresh Stats"})]})]}),(0,o.jsxs)("div",{className:"system-status",style:{marginTop:"20px",padding:"15px",backgroundColor:qt.systemStatus==="Online"?"#e8f5e8":"#ffe6e6",borderRadius:"8px",border:`2px solid ${qt.systemStatus==="Online"?"#28a745":"#dc3545"}`},children:[(0,o.jsxs)("h4",{children:["System Status: ",(0,o.jsx)("span",{style:{color:qt.systemStatus==="Online"?"#28a745":"#dc3545",fontWeight:"bold"},children:qt.systemStatus||"Checking..."})]}),(0,o.jsxs)("p",{children:["Last Updated: ",new Date(qt.lastUpdated||Date.now()).toLocaleString()]})]})]}),ye==="users"&&(0,o.jsxs)("div",{className:"user-management",children:[(0,o.jsx)("div",{className:"section-header",children:(0,o.jsx)("h3",{children:"\u{1F465} Users"})}),(0,o.jsxs)("p",{children:["Users, roles and module access are managed in the main system under ",(0,o.jsx)("strong",{children:"\u0625\u062F\u0627\u0631\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645\u064A\u0646"}),". The same login is used here."]})]}),ye==="statistics"&&(0,o.jsxs)("div",{className:"statistics-tab",children:[(0,o.jsx)("h3",{children:"\u{1F4C8} System Statistics"}),(0,o.jsxs)("div",{className:"stats-grid",children:[(0,o.jsxs)("div",{className:"stat-item",children:[(0,o.jsx)("h4",{children:"Database Overview"}),(0,o.jsxs)("ul",{children:[(0,o.jsxs)("li",{children:["Medications: ",(0,o.jsx)("strong",{children:qt.totalMedications||0})]}),(0,o.jsxs)("li",{children:["Patients: ",(0,o.jsx)("strong",{children:qt.totalPatients||0})]}),(0,o.jsxs)("li",{children:["Users: ",(0,o.jsx)("strong",{children:qt.totalUsers||0})]}),(0,o.jsxs)("li",{children:["Audit Logs: ",(0,o.jsx)("strong",{children:qt.auditLogsCount||0})]}),(0,o.jsxs)("li",{children:["Protocols: ",(0,o.jsx)("strong",{children:qt.totalMedicationGroups||0})]})]})]}),(0,o.jsxs)("div",{className:"stat-item",children:[(0,o.jsx)("h4",{children:"Quick Actions"}),(0,o.jsx)("button",{onClick:ro,className:"refresh-stats-btn",children:"\u{1F504} Refresh Statistics"}),(0,o.jsx)("button",{onClick:si,className:"manage-protocols-btn",children:"\u{1F4CB} Manage Protocols"})]})]})]}),ye==="activity"&&(0,o.jsxs)("div",{className:"activity-tab",children:[(0,o.jsx)("h3",{children:"\u{1F504} Recent System Activity"}),(0,o.jsx)("div",{className:"activities-list",children:os.length===0?(0,o.jsx)("p",{children:"No recent activity found."}):(0,o.jsx)("div",{className:"activities-table-container",children:(0,o.jsxs)("table",{className:"activities-table",children:[(0,o.jsx)("thead",{children:(0,o.jsxs)("tr",{children:[(0,o.jsx)("th",{children:"Date"}),(0,o.jsx)("th",{children:"Patient"}),(0,o.jsx)("th",{children:"Drug"}),(0,o.jsx)("th",{children:"Printed By"}),(0,o.jsx)("th",{children:"From Protocol"})]})}),(0,o.jsx)("tbody",{children:os.map((r,d)=>(0,o.jsxs)("tr",{className:d%2===0?"even":"odd",children:[(0,o.jsx)("td",{children:new Date(r.timestamp).toLocaleString()}),(0,o.jsx)("td",{children:r.patientName}),(0,o.jsx)("td",{children:r.drugName}),(0,o.jsx)("td",{children:r.printedBy}),(0,o.jsx)("td",{children:r.fromGroup||"-"})]},`${r.id||d}-${d}`))})]})})})]}),ye==="protocols"&&(0,o.jsxs)("div",{className:"protocols-tab",children:[(0,o.jsxs)("div",{className:"section-header",children:[(0,o.jsx)("h3",{children:"\u{1F4CB} Medication Protocols Management"}),(0,o.jsx)("button",{onClick:si,className:"manage-protocols-main-btn",children:"\u{1F4CB} Open Protocol Manager"})]}),(0,o.jsxs)("div",{className:"protocols-stats",children:[(0,o.jsxs)("div",{className:"stats-card",children:[(0,o.jsx)("h4",{children:"Total Protocols"}),(0,o.jsx)("p",{className:"stat-number",children:Xt.length})]}),(0,o.jsxs)("div",{className:"stats-card",children:[(0,o.jsx)("h4",{children:"Average Medications per Protocol"}),(0,o.jsx)("p",{className:"stat-number",children:Xt.length>0?Math.round(Xt.reduce((r,d)=>{var S;return r+(d.drugCount||((S=d.drugs)==null?void 0:S.length)||0)},0)/Xt.length):0})]})]}),(0,o.jsxs)("div",{className:"recent-protocols",children:[(0,o.jsx)("h4",{children:"Recently Created Protocols"}),Xt.slice(0,5).length===0?(0,o.jsx)("p",{children:"No protocols created yet."}):(0,o.jsx)("div",{className:"protocols-list-mini",children:Xt.slice(0,5).map(r=>{var d;return(0,o.jsxs)("div",{className:"protocol-item-mini",children:[(0,o.jsx)("strong",{children:r.groupName}),(0,o.jsxs)("span",{children:[r.drugCount||((d=r.drugs)==null?void 0:d.length)||0," medications"]}),(0,o.jsx)("button",{onClick:()=>{ss(r),Kl(!0)},className:"view-protocol-btn",children:"View"})]},`${r.groupId}-mini`)})})]}),(0,o.jsxs)("div",{className:"protocols-actions",children:[(0,o.jsx)("button",{onClick:gs,className:"create-protocol-btn",children:"\u2795 Create New Protocol"}),(0,o.jsx)("button",{onClick:za,className:"refresh-protocols-btn",children:"\u{1F504} Refresh Protocols"})]})]})]})]})}),Cp&&(0,o.jsx)("div",{className:"modal-overlay",children:(0,o.jsxs)("div",{className:"modal-content",children:[(0,o.jsxs)("div",{className:"modal-header",children:[(0,o.jsx)("h2",{children:W?"\u270F\uFE0F Edit User":"\u2795 Add New User"}),(0,o.jsx)("button",{className:"close-button",onClick:bi,children:"\u2715"})]}),(0,o.jsxs)("div",{className:"modal-body",children:[(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Username *"}),(0,o.jsx)("input",{type:"text",value:W?W.UserName:_t.username,onChange:r=>$l("username",r.target.value),placeholder:"Enter username",required:!0})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsxs)("label",{children:["Password ",!W&&"*"]}),(0,o.jsx)("input",{type:"password",value:W?W.password||"":_t.password,onChange:r=>$l("password",r.target.value),placeholder:W?"Leave blank to keep current":"Enter password",required:!W}),W&&(0,o.jsx)("small",{children:"Leave blank to keep current password"})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Full Name *"}),(0,o.jsx)("input",{type:"text",value:W?W.FullName:_t.fullName,onChange:r=>$l("fullName",r.target.value),placeholder:"Enter full name",required:!0})]}),(0,o.jsxs)("div",{className:"form-group",children:[(0,o.jsx)("label",{children:"Access Level"}),(0,o.jsxs)("select",{value:W?W.AccessLevel:_t.accessLevel,onChange:r=>$l("accessLevel",r.target.value),children:[(0,o.jsx)("option",{value:"user",children:"User"}),(0,o.jsx)("option",{value:"manager",children:"Manager"}),(0,o.jsx)("option",{value:"admin",children:"Admin"})]})]}),(0,o.jsx)("div",{className:"form-group",children:(0,o.jsxs)("label",{children:[(0,o.jsx)("input",{type:"checkbox",checked:W?W.IsActive:_t.isActive,onChange:r=>$l("isActive",r.target.checked)}),"Active User"]})}),(0,o.jsxs)("div",{className:"modal-actions",children:[(0,o.jsx)("button",{className:"secondary-button",onClick:bi,children:"Cancel"}),W?(0,o.jsx)("button",{className:"primary-button",onClick:Sb,disabled:!W.UserName||!W.FullName,children:"\u{1F4BE} Update User"}):(0,o.jsx)("button",{className:"primary-button",onClick:xb,disabled:!_t.username||!_t.password||!_t.fullName,children:"\u{1F4BE} Add User"})]})]})]})})]}):(0,o.jsx)("div",{className:"App",children:(0,o.jsx)("div",{style:{padding:"40px",textAlign:"center"},children:ls?(0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)("h2",{children:"\u{1F48A} Medication Label System"}),(0,o.jsx)("p",{style:{color:"#c0392b"},children:ls}),(0,o.jsx)("button",{onClick:ai,children:"Retry"})]}):(0,o.jsx)("p",{children:"Loading\u2026"})})})}var Sp=Bh;var Np=`/* Isolation layer. The host page loads Tailwind (CDN) whose "preflight" resets headings, lists,
   borders and box-sizing, and sets direction:rtl on inputs/buttons/tables. The labeler was designed
   without those, so restore browser defaults INSIDE the module only. Specificity is kept low
   (1,0,0) so every class rule from App.css still wins. */
#labelPrintingRoot {
  direction: ltr; text-align: left;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell',
    'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif;
  line-height: normal; color: #000;
  -webkit-font-smoothing: antialiased;
}
#labelPrintingRoot *, #labelPrintingRoot *::before, #labelPrintingRoot *::after {
  box-sizing: content-box; border-width: revert; border-style: revert; border-color: revert;
}
#labelPrintingRoot input, #labelPrintingRoot select, #labelPrintingRoot textarea,
#labelPrintingRoot button, #labelPrintingRoot table { direction: ltr; font-family: inherit; }
#labelPrintingRoot h1, #labelPrintingRoot h2, #labelPrintingRoot h3,
#labelPrintingRoot h4, #labelPrintingRoot h5, #labelPrintingRoot h6 { font-size: revert; font-weight: revert; margin: revert; }
#labelPrintingRoot p, #labelPrintingRoot blockquote { margin: revert; }
#labelPrintingRoot ul, #labelPrintingRoot ol { list-style: revert; margin: revert; padding: revert; }
#labelPrintingRoot img, #labelPrintingRoot svg, #labelPrintingRoot video { display: revert; max-width: revert; height: revert; vertical-align: revert; }
#labelPrintingRoot table { border-collapse: revert; border-color: revert; text-indent: revert; }
#labelPrintingRoot button, #labelPrintingRoot input, #labelPrintingRoot select, #labelPrintingRoot textarea {
  font-size: revert; line-height: revert; color: revert; margin: revert; padding: revert; background-color: revert;
}
#labelPrintingRoot button { cursor: pointer; }
#labelPrintingRoot a { color: revert; text-decoration: revert; }

#labelPrintingRoot .App {
  font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
  background: #f5f5f5;
  min-height: 100vh;
}

/* Login Styles */
#labelPrintingRoot .login-container {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
}

#labelPrintingRoot .login-box {
  background: white;
  padding: 40px;
  border-radius: 10px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.2);
  width: 400px;
  text-align: center;
}

#labelPrintingRoot .login-box h1 {
  margin-bottom: 30px;
  color: #333;
}

#labelPrintingRoot .form-group {
  margin-bottom: 20px;
  text-align: left;
}

#labelPrintingRoot .form-group label {
  display: block;
  margin-bottom: 5px;
  font-weight: 600;
  color: #555;
}

#labelPrintingRoot .form-group input {
  width: 100%;
  padding: 12px;
  border: 2px solid #ddd;
  border-radius: 5px;
  font-size: 16px;
  box-sizing: border-box;
}

#labelPrintingRoot .form-group input:focus {
  border-color: #667eea;
  outline: none;
}

/* Main App Styles */
#labelPrintingRoot .app-header {
  background: #2c3e50;
  color: white;
  padding: 15px 30px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
}

#labelPrintingRoot .app-header h1 {
  margin: 0;
  font-size: 24px;
}

#labelPrintingRoot .user-info {
  display: flex;
  align-items: center;
  gap: 15px;
}

#labelPrintingRoot .logout-btn {
  background: #e74c3c;
  color: white;
  border: none;
  padding: 8px 15px;
  border-radius: 5px;
  cursor: pointer;
}

#labelPrintingRoot .logout-btn:hover {
  background: #c0392b;
}

#labelPrintingRoot .main-container {
  display: flex;
  max-width: 1400px;
  margin: 0 auto;
  padding: 20px;
  gap: 20px;
}

#labelPrintingRoot .left-panel {
  flex: 1;
  min-width: 0;
}

#labelPrintingRoot .right-panel {
  width: 400px;
  min-width: 400px;
}

#labelPrintingRoot .section {
  background: white;
  padding: 20px;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
  margin-bottom: 20px;
}

#labelPrintingRoot .section h2 {
  margin-top: 0;
  margin-bottom: 15px;
  color: #2c3e50;
  border-bottom: 2px solid #ecf0f1;
  padding-bottom: 10px;
}

/* Patient Search */
#labelPrintingRoot .search-form .input-group {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

#labelPrintingRoot .search-form input {
  flex: 1;
  padding: 10px;
  border: 2px solid #ddd;
  border-radius: 5px;
}

#labelPrintingRoot .search-form button {
  background: #3498db;
  color: white;
  border: none;
  padding: 10px 20px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

#labelPrintingRoot .search-form button:hover {
  background: #2980b9;
}

#labelPrintingRoot .patient-info {
  background: #d4edda;
  padding: 15px;
  border-radius: 5px;
  border: 1px solid #c3e6cb;
}

#labelPrintingRoot .patient-info h3 {
  margin-top: 0;
  color: #155724;
}

/* Medications */
#labelPrintingRoot .search-input {
  width: 100%;
  padding: 10px;
  margin-bottom: 15px;
  border: 2px solid #ddd;
  border-radius: 5px;
  font-size: 16px;
  box-sizing: border-box;
}

#labelPrintingRoot .custom-instruction-toggle {
  margin-bottom: 15px;
  padding: 15px;
  background: #f8f9fa;
  border-radius: 5px;
  border: 1px solid #e9ecef;
}

#labelPrintingRoot .custom-instruction-toggle label {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 600;
  margin-bottom: 10px;
}

#labelPrintingRoot .custom-instruction-toggle textarea {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  resize: vertical;
  font-family: inherit;
}

#labelPrintingRoot .medications-list {
  max-height: 500px;
  overflow-y: auto;
}

#labelPrintingRoot .medication-item {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: 15px;
  border: 1px solid #ecf0f1;
  border-radius: 5px;
  margin-bottom: 10px;
  background: #f8f9fa;
}

#labelPrintingRoot .medication-item:hover {
  background: #e9ecef;
}

#labelPrintingRoot .medication-info {
  flex: 1;
}

#labelPrintingRoot .medication-info strong {
  display: block;
  margin-bottom: 5px;
  color: #2c3e50;
}

#labelPrintingRoot .medication-info p {
  margin: 5px 0;
  color: #555;
  font-size: 14px;
}

#labelPrintingRoot .medication-info small {
  color: #7f8c8d;
  font-size: 12px;
}

#labelPrintingRoot .medication-item button {
  background: #27ae60;
  color: white;
  border: none;
  padding: 8px 15px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  margin-left: 10px;
}

#labelPrintingRoot .medication-item button:hover:not(:disabled) {
  background: #219a52;
}

#labelPrintingRoot .medication-item button:disabled {
  background: #bdc3c7;
  cursor: not-allowed;
}

/* Basket */
#labelPrintingRoot .empty-basket {
  text-align: center;
  color: #7f8c8d;
  font-style: italic;
  padding: 20px;
}

#labelPrintingRoot .basket-list {
  max-height: 300px;
  overflow-y: auto;
  margin-bottom: 15px;
}

#labelPrintingRoot .basket-item {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: 12px;
  border: 1px solid #e9ecef;
  border-radius: 5px;
  margin-bottom: 8px;
  background: #f8f9fa;
}

#labelPrintingRoot .basket-info {
  flex: 1;
}

#labelPrintingRoot .basket-info strong {
  display: block;
  margin-bottom: 3px;
  color: #2c3e50;
  font-size: 14px;
}

#labelPrintingRoot .basket-info p {
  margin: 0;
  color: #555;
  font-size: 12px;
}

#labelPrintingRoot .remove-btn {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 16px;
  padding: 5px;
  margin-left: 10px;
}

#labelPrintingRoot .basket-controls {
  text-align: center;
}

#labelPrintingRoot .clear-btn {
  background: #e74c3c;
  color: white;
  border: none;
  padding: 10px 20px;
  border-radius: 5px;
  cursor: pointer;
}

#labelPrintingRoot .clear-btn:hover {
  background: #c0392b;
}

/* Expiry date input in basket */
#labelPrintingRoot .expiry-input {
  margin-top: 8px;
  padding: 5px;
  background: #f8f9fa;
  border-radius: 3px;
}

#labelPrintingRoot .expiry-input label {
  display: block;
  font-size: 11px;
  font-weight: 600;
  margin-bottom: 3px;
  color: #555;
}

#labelPrintingRoot .expiry-input input {
  width: 100%;
  padding: 4px;
  border: 1px solid #ddd;
  border-radius: 3px;
  font-size: 11px;
}

/* Adjust basket item for expiry date */
#labelPrintingRoot .basket-item {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: 12px;
  border: 1px solid #e9ecef;
  border-radius: 5px;
  margin-bottom: 8px;
  background: #f8f9fa;
}

#labelPrintingRoot .basket-info {
  flex: 1;
  min-width: 0;
}

#labelPrintingRoot .basket-info strong {
  display: block;
  margin-bottom: 3px;
  color: #2c3e50;
  font-size: 14px;
}

#labelPrintingRoot .basket-info p {
  margin: 0;
  color: #555;
  font-size: 12px;
  margin-bottom: 5px;
}

/* Print Controls */
#labelPrintingRoot .print-controls {
  background: #f8f9fa;
  padding: 15px;
  border-radius: 5px;
}

#labelPrintingRoot .print-controls .form-group {
  margin-bottom: 15px;
}

#labelPrintingRoot .print-controls label {
  display: block;
  margin-bottom: 5px;
  font-weight: 600;
  color: #555;
}

#labelPrintingRoot .print-controls input {
  width: 100%;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 5px;
  box-sizing: border-box;
}

#labelPrintingRoot .print-btn {
  background: #e67e22;
  color: white;
  border: none;
  padding: 12px 20px;
  border-radius: 5px;
  cursor: pointer;
  font-size: 16px;
  font-weight: 600;
  width: 100%;
  margin: 15px 0;
}

#labelPrintingRoot .print-btn:hover {
  background: #d35400;
}

#labelPrintingRoot .print-summary {
  background: white;
  padding: 15px;
  border-radius: 5px;
  border: 1px solid #e9ecef;
  font-size: 14px;
}

#labelPrintingRoot .print-summary p {
  margin: 5px 0;
}

/* Responsive */
@media (max-width: 1024px) {
  #labelPrintingRoot .main-container {
    flex-direction: column;
  }

  #labelPrintingRoot .right-panel {
    width: 100%;
    min-width: auto;
  }
}

/* Patient Management Styles */
#labelPrintingRoot .large-modal {
  width: 90%;
  max-width: 1200px;
  max-height: 90vh;
}

#labelPrintingRoot .patient-management-controls {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  gap: 15px;
  flex-wrap: wrap;
}

#labelPrintingRoot .search-container {
  flex: 1;
  min-width: 300px;
}

#labelPrintingRoot .search-container .search-form {
  display: flex;
  gap: 10px;
  align-items: center;
}

#labelPrintingRoot .search-container .search-input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

#labelPrintingRoot .clear-search {
  background: #6c757d;
  color: white;
  border: none;
  padding: 8px 12px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

#labelPrintingRoot .clear-search:hover {
  background: #545b62;
}

#labelPrintingRoot .add-patient-btn {
  background: #28a745;
  color: white;
  border: none;
  padding: 10px 15px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

#labelPrintingRoot .add-patient-btn:hover {
  background: #218838;
}

#labelPrintingRoot .patients-list-container {
  margin-top: 20px;
}

#labelPrintingRoot .list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 15px;
  padding-bottom: 10px;
  border-bottom: 1px solid #eee;
}

#labelPrintingRoot .list-header h3 {
  margin: 0;
  color: #333;
}

#labelPrintingRoot .pagination-info {
  color: #666;
  font-size: 0.9em;
}

#labelPrintingRoot .no-patients-message {
  text-align: center;
  padding: 40px;
  color: #666;
  background: #f8f9fa;
  border-radius: 5px;
}

#labelPrintingRoot .patients-table-container {
  max-height: 400px;
  overflow-y: auto;
  border: 1px solid #ddd;
  border-radius: 5px;
}

#labelPrintingRoot .patients-table {
  width: 100%;
  border-collapse: collapse;
  background: white;
}

#labelPrintingRoot .patients-table th {
  background: #f8f9fa;
  padding: 12px;
  text-align: left;
  font-weight: bold;
  border-bottom: 2px solid #dee2e6;
  position: sticky;
  top: 0;
}

#labelPrintingRoot .patients-table td {
  padding: 12px;
  border-bottom: 1px solid #dee2e6;
}

#labelPrintingRoot .patients-table tr.even {
  background: #f8f9fa;
}

#labelPrintingRoot .patients-table tr.odd {
  background: white;
}

#labelPrintingRoot .patients-table tr:hover {
  background: #e9ecef;
}

#labelPrintingRoot .patient-name-cell {
  font-weight: 500;
}

#labelPrintingRoot .actions-cell {
  white-space: nowrap;
}

#labelPrintingRoot .actions-cell button {
  margin: 0 2px;
  padding: 4px 8px;
  border: none;
  border-radius: 3px;
  cursor: pointer;
  font-size: 12px;
}

#labelPrintingRoot .select-btn {
  background: #17a2b8;
  color: white;
}

#labelPrintingRoot .select-btn:hover {
  background: #138496;
}

#labelPrintingRoot .edit-btn {
  background: #ffc107;
  color: black;
}

#labelPrintingRoot .edit-btn:hover {
  background: #e0a800;
}

#labelPrintingRoot .delete-btn {
  background: #dc3545;
  color: white;
}

#labelPrintingRoot .delete-btn:hover {
  background: #c82333;
}

#labelPrintingRoot .pagination-controls {
  display: flex;
  justify-content: center;
  align-items: center;
  margin-top: 20px;
  gap: 15px;
}

#labelPrintingRoot .pagination-btn {
  padding: 8px 15px;
  border: 1px solid #ddd;
  background: white;
  border-radius: 4px;
  cursor: pointer;
}

#labelPrintingRoot .pagination-btn:hover:not(:disabled) {
  background: #f8f9fa;
}

#labelPrintingRoot .pagination-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

#labelPrintingRoot .page-info {
  color: #666;
  font-weight: 500;
}

#labelPrintingRoot .current-patient-info {
  margin-top: 20px;
  padding: 15px;
  background: #e7f3ff;
  border-radius: 5px;
  border-left: 4px solid #007bff;
}

#labelPrintingRoot .current-patient-info h4 {
  margin: 0 0 10px 0;
  color: #0056b3;
}

#labelPrintingRoot .current-patient-info p {
  margin: 5px 0;
  color: #333;
}

/* Responsive Design */
@media (max-width: 768px) {
  #labelPrintingRoot .large-modal {
    width: 95%;
    margin: 10px;
  }

  #labelPrintingRoot .patient-management-controls {
    flex-direction: column;
    align-items: stretch;
  }

  #labelPrintingRoot .search-container {
    min-width: auto;
  }

  #labelPrintingRoot .patients-table-container {
    font-size: 14px;
  }

  #labelPrintingRoot .actions-cell {
    white-space: normal;
  }

  #labelPrintingRoot .actions-cell button {
    display: block;
    margin: 2px 0;
    width: 100%;
  }
}

/* Admin Panel Styles */
#labelPrintingRoot .extra-large-modal {
  width: 95%;
  max-width: 1400px;
  max-height: 90vh;
}

#labelPrintingRoot .admin-panel-btn,
#labelPrintingRoot .admin-panel-main-btn {
  background: #dc3545 !important;
  color: white;
  border: none;
  padding: 8px 15px;
  border-radius: 5px;
  cursor: pointer;
  margin-left: 10px;
}

#labelPrintingRoot .admin-panel-btn:hover,
#labelPrintingRoot .admin-panel-main-btn:hover {
  background: #c82333 !important;
}

#labelPrintingRoot .admin-tabs {
  display: flex;
  border-bottom: 1px solid #ddd;
  margin-bottom: 20px;
}

#labelPrintingRoot .admin-tab {
  padding: 12px 20px;
  border: none;
  background: none;
  cursor: pointer;
  border-bottom: 3px solid transparent;
  font-size: 14px;
}

#labelPrintingRoot .admin-tab.active {
  border-bottom-color: #007bff;
  background: #f8f9fa;
  font-weight: bold;
}

#labelPrintingRoot .admin-tab:hover {
  background: #f8f9fa;
}

/* Dashboard Styles */
#labelPrintingRoot .dashboard-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 20px;
  margin-bottom: 30px;
}

#labelPrintingRoot .dashboard-card {
  background: white;
  padding: 20px;
  border-radius: 8px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
  text-align: center;
  border-left: 4px solid #007bff;
}

#labelPrintingRoot .dashboard-card h4 {
  margin: 0 0 10px 0;
  color: #333;
}

#labelPrintingRoot .card-number {
  font-size: 2em;
  font-weight: bold;
  margin: 10px 0;
  color: #007bff;
}

#labelPrintingRoot .quick-actions {
  background: white;
  padding: 20px;
  border-radius: 8px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

#labelPrintingRoot .action-buttons {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

#labelPrintingRoot .action-btn {
  padding: 10px 15px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
}

#labelPrintingRoot .action-btn:hover {
  background: #218838;
}

/* User Management Styles */
#labelPrintingRoot .section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}

#labelPrintingRoot .add-user-btn {
  background: #28a745;
  color: white;
  border: none;
  padding: 10px 15px;
  border-radius: 5px;
  cursor: pointer;
}

#labelPrintingRoot .add-user-btn:hover {
  background: #218838;
}

#labelPrintingRoot .users-table-container {
  max-height: 400px;
  overflow-y: auto;
}

#labelPrintingRoot .users-table {
  width: 100%;
  border-collapse: collapse;
  background: white;
}

#labelPrintingRoot .users-table th {
  background: #f8f9fa;
  padding: 12px;
  text-align: left;
  font-weight: bold;
  border-bottom: 2px solid #dee2e6;
  position: sticky;
  top: 0;
}

#labelPrintingRoot .users-table td {
  padding: 12px;
  border-bottom: 1px solid #dee2e6;
}

#labelPrintingRoot .access-level {
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: bold;
}

#labelPrintingRoot .access-level.admin {
  background: #dc3545;
  color: white;
}

#labelPrintingRoot .access-level.manager {
  background: #ffc107;
  color: black;
}

#labelPrintingRoot .access-level.user {
  background: #6c757d;
  color: white;
}

#labelPrintingRoot .status {
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: bold;
}

#labelPrintingRoot .status.active {
  background: #28a745;
  color: white;
}

#labelPrintingRoot .status.inactive {
  background: #6c757d;
  color: white;
}

#labelPrintingRoot .user-actions {
  white-space: nowrap;
}

#labelPrintingRoot .edit-user-btn,
#labelPrintingRoot .delete-user-btn {
  padding: 4px 8px;
  border: none;
  border-radius: 3px;
  cursor: pointer;
  font-size: 12px;
  margin: 0 2px;
}

#labelPrintingRoot .edit-user-btn {
  background: #ffc107;
  color: black;
}

#labelPrintingRoot .edit-user-btn:hover {
  background: #e0a800;
}

#labelPrintingRoot .delete-user-btn {
  background: #dc3545;
  color: white;
}

#labelPrintingRoot .delete-user-btn:hover {
  background: #c82333;
}

/* Statistics Styles */
#labelPrintingRoot .stats-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

#labelPrintingRoot .stat-item {
  background: white;
  padding: 20px;
  border-radius: 8px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

#labelPrintingRoot .stat-item h4 {
  margin-top: 0;
  color: #333;
}

#labelPrintingRoot .stat-item ul {
  list-style: none;
  padding: 0;
}

#labelPrintingRoot .stat-item li {
  padding: 5px 0;
  border-bottom: 1px solid #eee;
}

#labelPrintingRoot .refresh-stats-btn,
#labelPrintingRoot .manage-users-btn {
  padding: 10px 15px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  margin: 5px;
}

#labelPrintingRoot .refresh-stats-btn {
  background: #17a2b8;
  color: white;
}

#labelPrintingRoot .manage-users-btn {
  background: #6f42c1;
  color: white;
}

/* Activities Styles */
#labelPrintingRoot .activities-table-container {
  max-height: 400px;
  overflow-y: auto;
}

#labelPrintingRoot .activities-table {
  width: 100%;
  border-collapse: collapse;
  background: white;
}

#labelPrintingRoot .activities-table th {
  background: #f8f9fa;
  padding: 12px;
  text-align: left;
  font-weight: bold;
  border-bottom: 2px solid #dee2e6;
  position: sticky;
  top: 0;
}

#labelPrintingRoot .activities-table td {
  padding: 12px;
  border-bottom: 1px solid #dee2e6;
}

/* Responsive Design */
@media (max-width: 768px) {
  #labelPrintingRoot .extra-large-modal {
    width: 98%;
    margin: 10px;
  }

  #labelPrintingRoot .admin-tabs {
    flex-direction: column;
  }

  #labelPrintingRoot .dashboard-cards {
    grid-template-columns: 1fr;
  }

  #labelPrintingRoot .stats-grid {
    grid-template-columns: 1fr;
  }

  #labelPrintingRoot .action-buttons {
    flex-direction: column;
  }

  #labelPrintingRoot .user-actions {
    white-space: normal;
  }

  #labelPrintingRoot .edit-user-btn,
  #labelPrintingRoot .delete-user-btn {
    display: block;
    margin: 2px 0;
    width: 100%;
  }
}

/* Styles for medications without expiry date requirement */
#labelPrintingRoot .no-expiry-required {
  background-color: #f8f9fa !important;
  border-left: 4px solid #6c757d !important;
}

#labelPrintingRoot .no-expiry-required:hover {
  background-color: #e9ecef !important;
}

#labelPrintingRoot .medication-item.no-expiry-required .medication-info small {
  color: #6c757d !important;
  font-weight: 500 !important;
}

/* Basket items without expiry date requirement */
#labelPrintingRoot .basket-item.no-expiry-required {
  background-color: #f8f9fa !important;
  border-left: 4px solid #6c757d !important;
}

/* Expiry info box for items without expiry date */
#labelPrintingRoot .expiry-info {
  margin-top: 10px;
  padding: 8px;
  background-color: #e9ecef;
  border-radius: 5px;
  border: 1px solid #dee2e6;
}

#labelPrintingRoot .expiry-info small {
  color: #6c757d;
  font-style: italic;
  display: flex;
  align-items: center;
  gap: 5px;
}

/* Custom drug modal - expiry checkbox */
#labelPrintingRoot .form-group.checkbox-group {
  margin: 15px 0;
  padding: 10px;
  background-color: #f8f9fa;
  border-radius: 5px;
}

#labelPrintingRoot .form-group.checkbox-group label {
  display: flex;
  align-items: center;
  cursor: pointer;
  font-weight: normal;
}

#labelPrintingRoot .form-group.checkbox-group input[type="checkbox"] {
  margin-right: 10px;
  width: auto;
}

#labelPrintingRoot .form-group.checkbox-group small {
  display: block;
  margin-top: 5px;
  color: #6c757d;
  font-size: 12px;
}

/* Print summary expiry status */
#labelPrintingRoot .expiry-status {
  padding: 8px;
  border-radius: 5px;
  margin-top: 5px;
  font-size: 13px;
}

#labelPrintingRoot .expiry-status.complete {
  background-color: #d4edda;
  color: #155724;
  border: 1px solid #c3e6cb;
}

#labelPrintingRoot .expiry-status.pending {
  background-color: #fff3cd;
  color: #856404;
  border: 1px solid #ffeaa7;
}

/* Tab Navigation */
#labelPrintingRoot .tab-navigation {
  display: flex;
  background: #f8f9fa;
  border-bottom: 1px solid #dee2e6;
  padding: 0 30px;
}

#labelPrintingRoot .tab-button {
  padding: 15px 20px;
  background: none;
  border: none;
  border-bottom: 3px solid transparent;
  cursor: pointer;
  font-size: 16px;
  color: #6c757d;
  transition: all 0.3s ease;
}

#labelPrintingRoot .tab-button:hover {
  color: #495057;
  background: #e9ecef;
}

#labelPrintingRoot .tab-button.active {
  color: #007bff;
  border-bottom-color: #007bff;
  font-weight: 600;
}

/* Quantity input in basket */
#labelPrintingRoot .quantity-input {
  margin-top: 8px;
  padding: 5px;
  background: #f8f9fa;
  border-radius: 3px;
}

#labelPrintingRoot .quantity-input label {
  display: block;
  font-size: 11px;
  font-weight: 600;
  margin-bottom: 3px;
  color: #555;
}

#labelPrintingRoot .quantity-input input {
  width: 60px;
  padding: 4px;
  border: 1px solid #ddd;
  border-radius: 3px;
  font-size: 11px;
}

/* Audit logs table updates */
#labelPrintingRoot .audit-logs-table {
  width: 100%;
  border-collapse: collapse;
  background: white;
}

#labelPrintingRoot .audit-logs-table th {
  background: #f8f9fa;
  padding: 12px;
  text-align: left;
  font-weight: bold;
  border-bottom: 2px solid #dee2e6;
  position: sticky;
  top: 0;
}

#labelPrintingRoot .audit-logs-table td {
  padding: 12px;
  border-bottom: 1px solid #dee2e6;
  font-size: 14px;
}

#labelPrintingRoot .audit-logs-table tr.even {
  background: #f8f9fa;
}

#labelPrintingRoot .audit-logs-table tr.odd {
  background: white;
}

#labelPrintingRoot .audit-logs-table tr:hover {
  background: #e9ecef;
}

/* Modal styles for expiry requirement */
#labelPrintingRoot .modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1000;
  padding: 20px;
}

#labelPrintingRoot .modal-content {
  background: white;
  border-radius: 8px;
  box-shadow: 0 5px 15px rgba(0, 0, 0, 0.3);
  max-width: 600px;
  width: 100%;
  max-height: 80vh;
  overflow-y: auto;
}

#labelPrintingRoot .modal-header {
  padding: 20px;
  border-bottom: 1px solid #dee2e6;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

#labelPrintingRoot .modal-header h2 {
  margin: 0;
  font-size: 20px;
}

#labelPrintingRoot .close-button {
  background: none;
  border: none;
  font-size: 24px;
  cursor: pointer;
  color: #6c757d;
}

#labelPrintingRoot .close-button:hover {
  color: #495057;
}

#labelPrintingRoot .modal-body {
  padding: 20px;
}

/* Responsive adjustments */
@media (max-width: 768px) {
  #labelPrintingRoot .no-expiry-required .medication-info small {
    font-size: 11px;
  }

  #labelPrintingRoot .expiry-info {
    font-size: 12px;
  }

  #labelPrintingRoot .tab-navigation {
    padding: 0 10px;
  }

  #labelPrintingRoot .tab-button {
    padding: 10px;
    font-size: 14px;
  }
}
/* Update the dashboard cards to include protocols card */
#labelPrintingRoot .dashboard-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 20px;
  margin: 20px 0;
}

/* Update the tab navigation if needed */
#labelPrintingRoot .admin-tabs {
  display: flex;
  gap: 10px;
  margin-bottom: 20px;
  border-bottom: 1px solid #dee2e6;
  padding-bottom: 10px;
}

#labelPrintingRoot .admin-tab {
  padding: 10px 20px;
  background: none;
  border: none;
  border-bottom: 3px solid transparent;
  cursor: pointer;
  font-size: 14px;
  color: #666;
}

#labelPrintingRoot .admin-tab.active {
  border-bottom-color: #4a6fa5;
  color: #4a6fa5;
  font-weight: bold;
}

/* Update modal sizes */
#labelPrintingRoot .large-modal .modal-content {
  max-width: 800px;
}

#labelPrintingRoot .extra-large-modal .modal-content {
  max-width: 1200px;
}

/* Update medication items for group styling */
#labelPrintingRoot .medication-item {
  padding: 15px;
  margin-bottom: 10px;
  border: 1px solid #dee2e6;
  border-radius: 8px;
  background-color: white;
  transition: all 0.2s;
}

#labelPrintingRoot .medication-item:hover {
  box-shadow: 0 2px 8px rgba(0,0,0,0.1);
  transform: translateY(-1px);
}

/* Update basket items for group indicator */
#labelPrintingRoot .basket-item {
  padding: 15px;
  margin-bottom: 10px;
  border: 1px solid #dee2e6;
  border-radius: 8px;
  background-color: white;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
}

/* Update search input */
#labelPrintingRoot .search-input {
  width: 100%;
  padding: 10px;
  border: 1px solid #dee2e6;
  border-radius: 5px;
  font-size: 14px;
  margin-bottom: 15px;
}

/* Update button styles for consistency */
#labelPrintingRoot button {
  padding: 8px 16px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  transition: all 0.2s;
}

#labelPrintingRoot button:hover {
  opacity: 0.9;
  transform: translateY(-1px);
}

#labelPrintingRoot button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  transform: none;
}

/* Update primary button colors */
#labelPrintingRoot .primary-button {
  background-color: #4a6fa5;
  color: white;
  font-weight: bold;
}

#labelPrintingRoot .secondary-button {
  background-color: #6c757d;
  color: white;
}

/* Update admin panel button colors */
#labelPrintingRoot .admin-panel-btn {
  background-color: #dc3545;
  color: white;
}

#labelPrintingRoot .logout-btn {
  background-color: #6c757d;
  color: white;
}

/* Update the group management button in main interface */
#labelPrintingRoot .group-management-button {
  background-color: #4a6fa5;
  color: white;
}`;var Dp=Ra(ei());(function(){if(!document.getElementById("_lblCss")){let e=document.createElement("style");e.id="_lblCss",e.textContent=Np,document.head.appendChild(e)}let t=null;window.loadLabelPrinting=function(){let a=document.getElementById("labelPrintingSection");if(!a){console.warn("[label-printing] #labelPrintingSection not found");return}let l=document.getElementById("labelPrintingRoot");l?window.dispatchEvent(new Event("labelprinting:open")):(a.innerHTML="",l=document.createElement("div"),l.id="labelPrintingRoot",a.appendChild(l),t=(0,Ep.createRoot)(l),t.render((0,Dp.jsx)(Sp,{})))},window.labelPrintingReady=!0})();})();
