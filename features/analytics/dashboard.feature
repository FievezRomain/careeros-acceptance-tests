Feature: View the owned job-search funnel in the browser
  # Executed through the protected Web route by npm run test:analytics-dashboard.
  @BR-ANA-001 @BR-ANA-002 @BR-ANA-003 @BR-ANA-006 @BR-ANA-007
  Scenario: The owner compares milestones and conversions over inclusive UTC dates
    Given the account has a synthetic report with both observed and unavailable milestones
    When the person opens Analytics and applies a valid date range
    Then the dashboard displays the chosen period and its observed account scope
    And displays an observed zero separately from an unavailable job, CV or application milestone
    And shows each rate alongside the numerator and denominator
    And source content and identifiers stay out of the report
    And reversed dates leave the current report and send no request

  @BR-ACC-001 @BR-ACC-002 @BR-ANA-002 @BR-ANA-006 @BR-ANA-007
  Scenario: Authorization and late responses preserve the report boundary
    Given a signed-in account displays a report
    When its next read is denied or its date selection changes while a request is pending
    Then the earlier report is cleared and late responses cannot restore it
    And anonymous visits ask for sign-in without fetching Analytics
    And a failed authorized range can be retried with the same dates
