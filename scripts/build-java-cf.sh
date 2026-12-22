#!/bin/bash

export APPROUTER_URL=https://skysand-dev-afcjdk.cfapps.sap.hana.ondemand.com
export SERVER_URL=https://skysand-dev-afcjdk-srv.cfapps.sap.hana.ondemand.com
export BROKER_PASSWORD_HASH="sha256:bjSRbxwyulDKrOtmta1jqf8wE2sIsIRvd9NlxXBza3M=:3BbPCS4MnRI2xTJH8LCs1bIv6xXCRPihNg+YmHs6JVE="
export BROKER_SERVICE_ID="c48d9d0b-4320-439e-8f4e-2ab0294bd971"
export BROKER_SERVICE_PLAN_ID="a7609272-ce22-41e0-a605-1ad3318ef2d5"

rm -rf temp/afcjdk
mkdir -p temp
cd temp
npm_config_allow_remote=all npx cds init afcjdk --java
cd afcjdk
cp ../../.npmrc . && npm install ../../../ # npm install github:cap-js-community/sap-afc-sdk
npx afc init cf
npx afc add -a app,broker,stub,mock,sample,test,http
npm test