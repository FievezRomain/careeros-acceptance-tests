@BR-ACC-001
Feature: Protect the CareerOS web workspace
  The public sign-in entry is available to everyone, while the application shell is rendered
  only after a browser session has been restored successfully.

  Scenario: Anonymous and invalid sessions cannot open the application shell
    Given the CareerOS web application is available
    When a visitor opens a protected workspace route without a valid session
    Then the visitor is redirected to sign in
    And no private workspace content or token is disclosed

  Scenario: A signed-in person can navigate inside the protected shell
    Given a synthetic person has a valid browser session
    When the person opens the protected workspace
    Then the application shell and its primary navigation are displayed
    And the response prevents browser caching of private content

  @BR-ACC-007
  Scenario: Return within five days and continue on the protected page
    Given a signed-in person who closes their browser
    When the person returns four days later using the same browser
    Then the person can continue in the protected workspace without entering credentials
    And the next five-day inactivity window begins at that return

  @BR-ACC-007
  Scenario: Active use reuses an access token until Keycloak's expiration
    Given the Web client has a valid access token
    When the person uses the workspace before that token expires
    Then the Web uses the existing token without contacting Keycloak to renew it
    And the first use after expiration renews the token automatically

  @BR-ACC-007
  Scenario: Idle tabs and API reads in the background do not extend the session
    Given a signed-in person who leaves a tab open without using it
    When the five-day inactivity window ends
    Then the protected workspace requires a new sign-in

  @BR-ACC-001 @BR-ACC-007
  Scenario: Signing out ends the session in every tab
    Given a person who has opened the workspace in multiple tabs
    When that person signs out
    Then returning to a protected page requires a new sign-in
